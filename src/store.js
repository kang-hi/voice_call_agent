// 예약·문자 대화 상태·사장님 알림 대기열을 JSON 파일 하나에 저장한다.
// 작은 업장 한 곳이 쓰는 규모라 데이터베이스 없이 파일로 충분하다. (규모가 커지면 이 파일만 DB로 바꾸면 됨)

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { randomInt } from "node:crypto";

const EMPTY = () => ({ reservations: [], sessions: {}, ownerQueue: [], log: [] });

export class Store {
  constructor(path) {
    this.path = path;
    this.data = path && existsSync(path) ? { ...EMPTY(), ...JSON.parse(readFileSync(path, "utf8")) } : EMPTY();
  }

  save() {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = this.path + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.path); // 쓰는 도중 꺼져도 파일이 깨지지 않게
  }

  reset() {
    this.data = EMPTY();
    this.save();
  }

  // ── 예약 ──
  get reservations() {
    return this.data.reservations;
  }

  newCode() {
    let code;
    do code = "R" + randomInt(1000, 10000);
    while (this.data.reservations.some((r) => r.code === code));
    return code;
  }

  addReservation({ phone, serviceId, serviceName, minutes, date, time, channel, now }) {
    const r = { code: this.newCode(), phone, serviceId, serviceName, minutes, date, time, channel, status: "confirmed", createdAt: now.toISOString() };
    this.data.reservations.push(r);
    this.addLog("reserved", r, now);
    this.save();
    return r;
  }

  cancelReservation(code, now) {
    const r = this.data.reservations.find((x) => x.code === code && x.status === "confirmed");
    if (!r) return null;
    r.status = "canceled";
    r.canceledAt = now.toISOString();
    this.addLog("canceled", r, now);
    this.save();
    return r;
  }

  /** 이 번호의 앞으로 남은 예약 (가까운 순) */
  upcomingFor(phone, todayKst) {
    return this.data.reservations
      .filter((r) => r.phone === phone && r.status === "confirmed" && r.date >= todayKst)
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  }

  // ── 문자 대화 상태 (번호별, 30분 지나면 잊음) ──
  getSession(phone, now) {
    const s = this.data.sessions[phone];
    if (!s) return null;
    if (now.getTime() - new Date(s.updatedAt).getTime() > 30 * 60 * 1000) {
      delete this.data.sessions[phone];
      return null;
    }
    return s;
  }

  setSession(phone, state, now) {
    if (state) this.data.sessions[phone] = { ...state, updatedAt: now.toISOString() };
    else delete this.data.sessions[phone];
    this.save();
  }

  // ── 운영 기록 (일일 리포트용) ──
  addLog(type, detail, now) {
    this.data.log.push({ type, at: now.toISOString(), ...detail });
    if (this.data.log.length > 2000) this.data.log.splice(0, this.data.log.length - 2000);
  }

  // ── 영업시간 밖 사장님 알림은 모아 두었다가 아침 리포트로 ──
  queueOwnerNote(text, now) {
    this.data.ownerQueue.push({ text, at: now.toISOString() });
    this.save();
  }

  takeOwnerQueue() {
    const q = this.data.ownerQueue;
    this.data.ownerQueue = [];
    this.save();
    return q;
  }
}
