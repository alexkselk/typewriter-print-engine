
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

    process.stdout.write('Removing Chromium...\n');

    await runtimeManager.remove('chromium');

    process.stdout.write('Chromium removed.\n');
    process.stdout.write(
        `Status: ${runtimeManager.getStatus('chromium')}\n`
    );
}

main().catch(error => {
    process.stderr.write(
        `Chromium removal failed: ${String(error)}\n`
    );

    process.exitCode = 1;
});
