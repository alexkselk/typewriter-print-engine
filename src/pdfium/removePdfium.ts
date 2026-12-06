
import * as path from 'path';

import { RuntimeManager } from '../runtime/runtimeManager';
import { PdfiumRuntime } from '../runtime/components/pdfiumRuntime';

async function main(): Promise<void> {
    const runtimePath = path.resolve(
        process.cwd(),
        '.dev-runtime',
        'runtime'
    );

    const runtimeManager = new RuntimeManager(runtimePath);

    runtimeManager.register(new PdfiumRuntime());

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
        process.stdout.write('Removing PDFium...\n');

        await runtimeManager.remove('pdfium');

        process.stdout.write('PDFium removed.\n');
        process.stdout.write(
            `Status: ${runtimeManager.getStatus('pdfium')}\n`
        );
    } finally {
        unsubscribe();
    }
}

main().catch(error => {
    process.stderr.write(
        `PDFium removal failed: ${String(error)}\n`
    );

    process.exitCode = 1;
});
