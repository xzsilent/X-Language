export class XppRuntime {
    constructor(workerUrl) {
        if (!workerUrl) {
            throw new Error("X++ Worker URL tidak tersedia.");
        }

        this.worker = new Worker(workerUrl, { type: "module" });
        this.nextId = 1;
        this.pending = new Map();
        this.disposed = false;

        this.worker.onmessage = event => {
            const message = event.data || {};
            const task = this.pending.get(message.id);
            if (!task) return;

            switch (message.type) {
                case "status":
                    task.onStatus?.(message.status);
                    break;

                case "started":
                    task.onStarted?.();
                    break;

                case "stdout":
                case "stderr":
                case "stdin":
                    task.onOutput?.(message.type, message.line);
                    break;

                case "needinput":
                    this.pending.delete(message.id);
                    task.resolve({ prompt: message.prompt });
                    break;

                case "complete":
                    this.pending.delete(message.id);
                    task.resolve({
                        exitCode: message.exitCode ?? 0,
                        keepOpen: message.keepOpen === true
                    });
                    break;

                case "fatal": {
                    this.pending.delete(message.id);
                    const error = new Error(
                        message.message || "X++ runtime mengalami kegagalan."
                    );
                    if (message.stack) error.stack = message.stack;
                    task.reject(error);
                    break;
                }
            }
        };

        this.worker.onerror = event => {
            this.#rejectAll(
                new Error(event.message || "X++ Worker mengalami kegagalan.")
            );
        };

        this.worker.onmessageerror = () => {
            this.#rejectAll(new Error("Pesan dari X++ Worker tidak valid."));
        };
    }

    #rejectAll(error) {
        for (const task of this.pending.values()) task.reject(error);
        this.pending.clear();
    }

    // Mengembalikan { exitCode, keepOpen }. Input diminta satu per satu lewat onInput.
    async run(source, callbacks = {}) {
        const inputs = [];

        for (;;) {
            const result = await this.#runOnce(source, inputs, callbacks);
            if (result.exitCode !== undefined) return result;

            const value = await callbacks.onInput?.(result.prompt);
            if (value === null || value === undefined) {
                throw new Error("Input dibatalkan.");
            }

            inputs.push(String(value));
            callbacks.onRestart?.();
        }
    }

    #runOnce(source, inputs, callbacks) {
        if (this.disposed) {
            return Promise.reject(new Error("X++ Runtime sudah dihentikan."));
        }
        if (typeof source !== "string") {
            return Promise.reject(new Error("Source X++ harus berupa string."));
        }

        const id = this.nextId++;

        return new Promise((resolve, reject) => {
            this.pending.set(id, {
                resolve,
                reject,
                onOutput: callbacks.onOutput,
                onStarted: callbacks.onStarted,
                onStatus: callbacks.onStatus
            });

            try {
                this.worker.postMessage({ type: "run", id, source, inputs });
            } catch (error) {
                this.pending.delete(id);
                reject(error);
            }
        });
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.#rejectAll(new Error("X++ Runtime telah dihentikan."));
        this.worker.terminate();
    }
}
