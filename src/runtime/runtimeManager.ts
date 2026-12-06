
export type RuntimeStatus =
    | 'not-installed'
    | 'checking'
    | 'downloading'
    | 'verifying'
    | 'ready'
    | 'failed';

export interface RuntimeProgress {
    stage: string;
    percent: number | null;
    artifact?: string;
}

export interface RuntimeProgressUpdate extends RuntimeProgress {
    status?: RuntimeStatus;
}

export interface RuntimeSnapshot {
    componentId: string;
    status: RuntimeStatus;
    progress: RuntimeProgress;
}

export type RuntimeProgressReporter = (
    update: RuntimeProgressUpdate
) => void;

export interface RuntimeComponent {
    readonly id: string;

    ensure(
        runtimePath: string,
        reportProgress: RuntimeProgressReporter
    ): Promise<string>;

    remove(
        runtimePath: string,
        reportProgress: RuntimeProgressReporter
    ): Promise<void>;
}

interface RuntimeOperation {
    type: 'ensure' | 'remove';
    promise: Promise<unknown>;
}

export type RuntimeListener = (snapshot: RuntimeSnapshot) => void;

export class RuntimeManager {
    private readonly components = new Map<string, RuntimeComponent>();
    private readonly operations = new Map<string, RuntimeOperation>();
    private readonly statuses = new Map<string, RuntimeStatus>();
    private readonly progresses = new Map<string, RuntimeProgress>();
    private readonly listeners = new Set<RuntimeListener>();

    constructor(private readonly runtimePath: string) {}

    register(component: RuntimeComponent): void {
        if (this.components.has(component.id)) {
            throw new Error(
                `Runtime component already registered: ${component.id}`
            );
        }

        this.components.set(component.id, component);
        this.statuses.set(component.id, 'not-installed');
        this.progresses.set(component.id, {
            stage: 'Not installed',
            percent: null
        });
    }

    subscribe(listener: RuntimeListener): () => void {
        this.listeners.add(listener);

        return () => {
            this.listeners.delete(listener);
        };
    }

    ensure(componentId: string): Promise<string> {
        const component = this.getComponent(componentId);
        const existing = this.operations.get(componentId);

        if (existing) {
            if (existing.type === 'ensure') {
                return existing.promise as Promise<string>;
            }

            throw new Error(
                `Runtime component is being removed: ${componentId}`
            );
        }

        this.publish(componentId, {
            status: 'checking',
            stage: 'Checking installation',
            percent: null
        });

        const promise = component.ensure(
            this.runtimePath,
            update => this.publish(componentId, update)
        ).then(result => {
            this.publish(componentId, {
                status: 'ready',
                stage: 'Ready',
                percent: 100
            });

            return result;
        }).catch(error => {
            this.publish(componentId, {
                status: 'failed',
                stage: 'Installation failed',
                percent: null
            });

            throw error;
        }).finally(() => {
            this.operations.delete(componentId);
        });

        this.operations.set(componentId, {
            type: 'ensure',
            promise
        });

        return promise;
    }

    remove(componentId: string): Promise<void> {
        const component = this.getComponent(componentId);
        const existing = this.operations.get(componentId);

        if (existing) {
            if (existing.type === 'remove') {
                return existing.promise as Promise<void>;
            }

            throw new Error(
                `Cannot remove runtime component while installation is running: ${componentId}`
            );
        }

        this.publish(componentId, {
            status: 'checking',
            stage: 'Removing',
            percent: null
        });

        const promise = component.remove(
            this.runtimePath,
            update => this.publish(componentId, update)
        ).then(() => {
            this.publish(componentId, {
                status: 'not-installed',
                stage: 'Not installed',
                percent: null
            });
        }).catch(error => {
            this.publish(componentId, {
                status: 'failed',
                stage: 'Removal failed',
                percent: null
            });

            throw error;
        }).finally(() => {
            this.operations.delete(componentId);
        });

        this.operations.set(componentId, {
            type: 'remove',
            promise
        });

        return promise;
    }

    getStatus(componentId: string): RuntimeStatus {
        this.getComponent(componentId);
        return this.statuses.get(componentId) ?? 'not-installed';
    }

    getProgress(componentId: string): RuntimeProgress {
        this.getComponent(componentId);

        const progress = this.progresses.get(componentId);

        return progress
            ? { ...progress }
            : { stage: 'Not installed', percent: null };
    }

    getSnapshot(componentId: string): RuntimeSnapshot {
        return {
            componentId,
            status: this.getStatus(componentId),
            progress: this.getProgress(componentId)
        };
    }

    private publish(
        componentId: string,
        update: RuntimeProgressUpdate
    ): void {
        if (update.status) {
            this.statuses.set(componentId, update.status);
        }

        const progress: RuntimeProgress = {
            stage: update.stage,
            percent: update.percent,
            ...(update.artifact ? { artifact: update.artifact } : {})
        };

        this.progresses.set(componentId, progress);

        const snapshot = this.getSnapshot(componentId);

        for (const listener of this.listeners) {
            try {
                listener(snapshot);
            } catch (error) {
                process.stderr.write(
                    `Runtime progress listener failed: ${String(error)}\n`
                );
            }
        }
    }

    private getComponent(componentId: string): RuntimeComponent {
        const component = this.components.get(componentId);

        if (!component) {
            throw new Error(
                `Runtime component not registered: ${componentId}`
            );
        }

        return component;
    }
}
