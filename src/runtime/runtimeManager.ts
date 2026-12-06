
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

export interface RuntimeComponent {
    readonly id: string;

    ensure(runtimePath: string): Promise<string>;

    remove(runtimePath: string): Promise<void>;

    getStatus(): RuntimeStatus;

    getProgress(): RuntimeProgress;
}

interface RuntimeOperation {
    type: 'ensure' | 'remove';
    promise: Promise<unknown>;
}

export class RuntimeManager {
    private readonly components = new Map<string, RuntimeComponent>();
    private readonly operations = new Map<string, RuntimeOperation>();

    constructor(private readonly runtimePath: string) {}

    register(component: RuntimeComponent): void {
        if (this.components.has(component.id)) {
            throw new Error(
                `Runtime component already registered: ${component.id}`
            );
        }

        this.components.set(component.id, component);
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

        const promise = component.ensure(this.runtimePath).finally(() => {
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

        const promise = component.remove(this.runtimePath).finally(() => {
            this.operations.delete(componentId);
        });

        this.operations.set(componentId, {
            type: 'remove',
            promise
        });

        return promise;
    }

    getStatus(componentId: string): RuntimeStatus {
        return this.getComponent(componentId).getStatus();
    }

    getProgress(componentId: string): RuntimeProgress {
        return this.getComponent(componentId).getProgress();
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
