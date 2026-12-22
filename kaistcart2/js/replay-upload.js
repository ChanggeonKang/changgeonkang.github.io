import { SEGMENT_TICKS, packState } from './replay-state.js?v=github-records-1';

export function inputMask(keys) {
  return (keys.up ? 1 : 0) | (keys.down ? 2 : 0) | (keys.left ? 4 : 0)
    | (keys.right ? 8 : 0) | (keys.drift ? 16 : 0);
}

const REASONS = {
  state_mismatch: 'The replay did not match this drive.',
  invalid_route: 'The replay left the course.',
  course_incomplete: 'The replay did not complete the course.',
  outdated_game: 'The game was updated. Reload the page and try again.',
};

// Records a ranked lap on this device, then submits it once at the finish.
export class ReplayUpload {
  constructor(session, client, changed, {pollMs = 5000, giveUpMs = 600000} = {}) {
    Object.assign(this, {session, client, changed, pollMs, giveUpMs});
    this.inputs = [];
    this.states = [];
    this.total = 0;
    this.phase = 'driving';   // driving, sending, verifying
    this.closed = false;      // the lap is over; nothing more is recorded
    this.terminal = false;    // the outcome is final
    this.disposed = false;
    this.failures = 0;
    this.timer = null;
    this.error = null;
    this.result = null;
  }

  /** Record one physics tick, called after the tick has been simulated. */
  capture(mask, driver, reverseHold, finished) {
    if (this.disposed || this.closed) return;
    const last = this.inputs[this.inputs.length - 1];
    if (last && last[1] === mask) last[0]++; else this.inputs.push([1, mask]);
    this.total++;
    if (!finished && this.total % SEGMENT_TICKS === 0) this.states.push(structuredClone(packState(driver, reverseHold)));
  }

  finish(timeMs) {
    if (this.disposed || this.closed) return;
    this.timeMs = timeMs;
    this.closed = true;
    this.phase = 'sending';
    void this.advance();
  }

  reject(message) {
    if (this.disposed || this.closed) return;
    this.closed = this.terminal = true;
    this.result = {status: 'invalid'};
    this.error = new Error(message);
  }

  retry() {
    if (this.disposed || this.terminal || this.running) return;
    this.error = null;
    this.failures = 0;
    this.since = null;
    void this.advance();
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.inputs = this.states = null;
  }

  async advance() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.running) return;
    this.running = true;
    try {
      if (this.phase === 'sending') {
        await this.client.submit(this.session, this.inputs, this.states, this.timeMs);
        this.phase = 'verifying';
      } else {
        const result = await this.client.result(this.session);
        if (result.status === 'finished' && (!Number.isSafeInteger(result.run?.timeMs) || result.run.timeMs <= 0)) throw new Error('The verified time could not be read.');
        if (result.status === 'finished' || result.status === 'invalid') {
          this.terminal = true;
          this.result = result;
          if (result.status === 'invalid') this.error = new Error(REASONS[result.reason] || 'The lap could not be verified.');
          this.inputs = this.states = null;
        }
      }
      if (!this.terminal) {
        this.error = null;
        this.since ??= Date.now();
        if (Date.now() - this.since > this.giveUpMs) this.error = new Error('Verification is taking longer than usual. Your lap is saved and will still be ranked.');
      }
      this.failures = 0;
    } catch (error) {
      this.error = error;
      if (error.retryable === false) this.terminal = true;
      else this.failures++;
    } finally { this.running = false; }
    if (this.disposed) return;
    const waiting = !this.terminal && (!this.error || this.failures > 0) && this.failures < 6;
    if (waiting) this.timer = setTimeout(() => void this.advance(), this.pollMs * Math.min(8, 2 ** this.failures));
    this.changed(this);
  }
}
