// 예약 장부·업장 설정·문자 대화 상태·운영 기록을 SQLite 파일 하나에 저장한다.
// Node.js 내장 node:sqlite를 써서 설치할 것이 없다. (서버가 꺼졌다 켜져도 그대로 남음)

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomInt } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
create table if not exists reservations (
  code text primary key,
  phone text,
  service_id text not null,
  service_name text not null,
  minutes integer not null,
  date text not null,
  time text not null,
  channel text not null,            -- phone | sms | ai | admin
  status text not null default 'confirmed',
  memo text,
  created_at text not null,
  canceled_at text,
  reminded_at text
);
create index if not exists reservations_date on reservations(date);
create index if not exists reservations_phone on reservations(phone);
create table if not exists sessions (phone text primary key, state text not null, updated_at text not null);
create table if not exists owner_queue (id integer primary key autoincrement, text text not null, at text not null);
create table if not exists log (id integer primary key autoincrement, type text not null, at text not null, detail text);
create table if not exists settings (key text primary key, value text not null);
`;

const rowToRes = (r) => r && {
  code: r.code, phone: r.phone, serviceId: r.service_id, serviceName: r.service_name, minutes: r.minutes,
  date: r.date, time: r.time, channel: r.channel, status: r.status, memo: r.memo ?? undefined,
  createdAt: r.created_at, canceledAt: r.canceled_at ?? undefined, remindedAt: r.reminded_at ?? undefined,
};

export class Store {
  /** path가 없으면 메모리(테스트용) */
  constructor(path) {
    if (path) mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path ?? ":memory:");
    this.db.exec("pragma journal_mode = wal; pragma busy_timeout = 3000;");
    this.db.exec(SCHEMA);
  }

  save() {} // 예전 JSON 저장소와 같은 모양을 위해 남겨 둠 (SQLite는 바로 저장됨)

  reset() {
    this.db.exec("delete from reservations; delete from sessions; delete from owner_queue; delete from log;");
  }

  // ── 업장 설정 (관리 화면에서 고침) ──
  getSetting(key) {
    const r = this.db.prepare("select value from settings where key = ?").get(key);
    return r ? JSON.parse(r.value) : null;
  }
  setSetting(key, value) {
    this.db.prepare("insert into settings(key, value) values(?, ?) on conflict(key) do update set value = excluded.value").run(key, JSON.stringify(value));
  }

  // ── 예약 ──
  get reservations() {
    return this.db.prepare("select * from reservations order by date, time").all().map(rowToRes);
  }

  /** from~to(포함) 날짜의 예약 */
  reservationsBetween(from, to) {
    return this.db.prepare("select * from reservations where date between ? and ? order by date, time").all(from, to).map(rowToRes);
  }

  get(code) {
    return rowToRes(this.db.prepare("select * from reservations where code = ?").get(code));
  }

  newCode() {
    let code;
    do code = "R" + randomInt(1000, 10000);
    while (this.db.prepare("select 1 from reservations where code = ?").get(code));
    return code;
  }

  addReservation({ phone, serviceId, serviceName, minutes, date, time, channel, memo, now }) {
    const code = this.newCode();
    this.db
      .prepare("insert into reservations(code, phone, service_id, service_name, minutes, date, time, channel, memo, created_at) values(?,?,?,?,?,?,?,?,?,?)")
      .run(code, phone ?? null, serviceId, serviceName, minutes, date, time, channel, memo ?? null, now.toISOString());
    const r = this.get(code);
    this.addLog("reserved", r, now);
    return r;
  }

  cancelReservation(code, now) {
    const done = this.db.prepare("update reservations set status = 'canceled', canceled_at = ? where code = ? and status = 'confirmed'").run(now.toISOString(), code ?? "");
    if (!done.changes) return null;
    const r = this.get(code);
    this.addLog("canceled", r, now);
    return r;
  }

  /** 이 번호의 앞으로 남은 예약 (가까운 순) */
  upcomingFor(phone, todayKst) {
    if (!phone) return [];
    return this.db.prepare("select * from reservations where phone = ? and status = 'confirmed' and date >= ? order by date, time").all(phone, todayKst).map(rowToRes);
  }

  /** 전날 리마인드 대상: 그 날짜의 확정 예약 중 아직 안 보낸 것 */
  toRemind(date) {
    return this.db.prepare("select * from reservations where date = ? and status = 'confirmed' and reminded_at is null and phone is not null").all(date).map(rowToRes);
  }
  markReminded(code, now) {
    this.db.prepare("update reservations set reminded_at = ? where code = ?").run(now.toISOString(), code);
  }

  /** 개인정보 파기: beforeDate보다 오래된 예약의 전화번호를 지우고, 오래된 기록도 지운다 */
  purgeBefore(beforeDate, beforeIso) {
    const a = this.db.prepare("update reservations set phone = null where date < ? and phone is not null").run(beforeDate).changes;
    const b = this.db.prepare("delete from log where at < ?").run(beforeIso).changes;
    this.db.prepare("delete from sessions where updated_at < ?").run(beforeIso);
    return { reservations: Number(a), logs: Number(b) };
  }

  // ── 문자 대화 상태 (번호별, 30분 지나면 잊음) ──
  getSession(phone, now) {
    const r = this.db.prepare("select * from sessions where phone = ?").get(phone);
    if (!r) return null;
    if (now.getTime() - Date.parse(r.updated_at) > 30 * 60 * 1000) {
      this.setSession(phone, null, now);
      return null;
    }
    return JSON.parse(r.state);
  }

  setSession(phone, state, now) {
    if (state) {
      this.db.prepare("insert into sessions(phone, state, updated_at) values(?,?,?) on conflict(phone) do update set state = excluded.state, updated_at = excluded.updated_at")
        .run(phone, JSON.stringify(state), now.toISOString());
    } else this.db.prepare("delete from sessions where phone = ?").run(phone);
  }

  // ── 운영 기록 (리포트용) ──
  addLog(type, detail, now) {
    this.db.prepare("insert into log(type, at, detail) values(?,?,?)").run(type, now.toISOString(), JSON.stringify(detail ?? {}));
  }
  logsSince(iso) {
    return this.db.prepare("select type, at, detail from log where at >= ? order by id").all(iso).map((l) => ({ type: l.type, at: l.at, ...JSON.parse(l.detail) }));
  }

  // ── 영업시간 밖 사장님 알림은 모아 두었다가 아침 리포트로 ──
  queueOwnerNote(text, now) {
    this.db.prepare("insert into owner_queue(text, at) values(?, ?)").run(text, now.toISOString());
  }
  get ownerQueue() {
    return this.db.prepare("select text, at from owner_queue order by id").all().map((r) => ({ ...r }));
  }
  takeOwnerQueue() {
    const q = this.ownerQueue;
    this.db.exec("delete from owner_queue");
    return q;
  }

  /** 예전 코드·테스트 호환용 (store.data.log, store.data.ownerQueue) */
  get data() {
    const self = this;
    return {
      get log() { return self.logsSince("0000"); },
      get ownerQueue() { return self.ownerQueue; },
    };
  }
}
