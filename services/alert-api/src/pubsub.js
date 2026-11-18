export class InProcessPubSub {
  #subscribers = new Map();

  subscribe(topic, listener) {
    const listeners = this.#subscribers.get(topic) || new Set();
    listeners.add(listener);
    this.#subscribers.set(topic, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.#subscribers.delete(topic);
    };
  }

  async publish(topic, event) {
    for (const listener of this.#subscribers.get(topic) || []) {
      await listener(event);
    }
  }
}
