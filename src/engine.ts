
import * as path from 'path';
import { PrintEngine } from './core/engine';

async function main(): Promise<void> {
    const configuredPort = process.env.TYPEWRITER_PRINT_PORT;
    const port = configuredPort === undefined ? 0 : Number(configuredPort);

    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(
            'TYPEWRITER_PRINT_PORT must be an integer between 0 and 65535.'
        );
    }

    const runtimePath = process.env.TYPEWRITER_RUNTIME_PATH
        ? path.resolve(process.env.TYPEWRITER_RUNTIME_PATH)
        : path.resolve(process.cwd(), '.dev-runtime', 'runtime');

    const engine = new PrintEngine({
        host: '127.0.0.1',
        port,
        runtimePath
    });

    const address = await engine.start();

    process.stdout.write(
        `TypeWriter Print Engine is running at http://${address.host}:${address.port}\n`
    );

    process.stdout.write(
        `Status endpoint: http://${address.host}:${address.port}/api/v1/status\n`
    );

    let stopping = false;

    const shutdown = async (): Promise<void> => {
        if (stopping) {
            return;
        }

        stopping = true;

        process.stdout.write('Stopping TypeWriter Print Engine...\n');

        try {
            await engine.stop();
            process.exitCode = 0;
        } catch (error) {
            process.stderr.write(`Shutdown failed: ${String(error)}\n`);
            process.exitCode = 1;
        }
    };

    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
}

main().catch((error: unknown) => {
    process.stderr.write(
        `TypeWriter Print Engine failed to start: ${String(error)}\n`
    );

    process.exitCode = 1;
});
