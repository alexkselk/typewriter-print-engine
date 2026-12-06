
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
        process.stdout.write('Checking PDFium...\n');

        const dllPath = await runtimeManager.ensure('pdfium');

        process.stdout.write('\nPDFium is ready.\n');
        process.stdout.write(
            `Status: ${runtimeManager.getStatus('pdfium')}\n`
        );
        process.stdout.write(`DLL: ${dllPath}\n`);
    } finally {
        unsubscribe();
    }
}

main().catch(error => {
    process.stderr.write(
        `PDFium setup failed: ${String(error)}\n`
    );

    process.exitCode = 1;
});
