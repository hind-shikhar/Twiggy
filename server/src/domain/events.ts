import { EventEmitter } from 'node:events';
import type { OrderStatus } from './types.js';

/**
 * In-process pub/sub for live order tracking (brief G3). SSE handlers and the Genie agent both
 * subscribe here.
 *
 * Single-process by design: this is a hackathon deployment on one Render service. The ticker
 * writes OrderEvent rows as it goes, so a restart loses pushes but never loses history -- a
 * reconnecting client replays from the database and is immediately correct.
 */
export interface OrderStatusEvent {
  type: 'order_status';
  userId: string;
  orderId: string;
  status: OrderStatus;
  note: string;
  minutesRemaining: number;
  at: string;
}

class Bus extends EventEmitter {
  publishOrderStatus(e: OrderStatusEvent) {
    this.emit('order_status', e);
    this.emit(`user:${e.userId}`, e);
  }

  /** Returns an unsubscribe function, so handlers cannot leak listeners on disconnect. */
  onUser(userId: string, handler: (e: OrderStatusEvent) => void): () => void {
    const key = `user:${userId}`;
    this.on(key, handler);
    return () => this.off(key, handler);
  }
}

export const bus = new Bus();
// One SSE stream per browser tab plus eval workers: the default cap of 10 is too low.
bus.setMaxListeners(200);
