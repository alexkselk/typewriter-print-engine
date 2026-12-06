export interface EngineStatus {
    name: string;
    version: string;
    status: 'running';
    uptimeSeconds: number;
    processId: number;
}

const startedAt = Date.now();

export function getStatus(): EngineStatus {
    return {
        name: 'TypeWriter Print Engine',
        version: '0.1.0',
        status: 'running',
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
        processId: process.pid
    };
}