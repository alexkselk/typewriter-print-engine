
import * as path from 'path';

import { RuntimeManager } from '../runtime/runtimeManager';
import { ChromiumRuntime } from '../runtime/components/chromiumRuntime';

async function main(): Promise<void> {
    const runtimePath = path.resolve(
        process.cwd(),
        '.dev-runtime',
        'runtime'
    );

    const runtimeManager = new RuntimeManager(runtimePath);

    runtimeManager.register(new ChromiumRuntime());

    const unsubscribe = runtimeManager.subscribe(snapshot => {
        const { progress, status, componentId } = snapshot;
        const percent = progress.percent === null
            ? ''
            : ` ${progress.percent}%`;

        const artifact = progress.artifact
            ? ` [${progress.artifact}]`
            : '';

        process.stdout.write(
            `[${componentId}] ${status}: ${progress.stage}${percent}${artifact}\n`
        );
    });

    try {
        process.stdout.write('Checking Chromium...\n');

        const executablePath = await runtimeManager.ensure('chromium');

        process.stdout.write('\nChromium is ready.\n');
        process.stdout.write(
            `Status: ${runtimeManager.getStatus('chromium')}\n`
        );
        process.stdout.write(`Executable: ${executablePath}\n`);
    } finally {
        unsubscribe();
    }
}

main().catch(error => {
    process.stderr.write(
        `Chromium setup failed: ${String(error)}\n`
    );

    process.exitCode = 1;
});
