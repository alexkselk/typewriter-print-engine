
import * as path from 'path';

import { RuntimeManager } from '../runtime/runtimeManager';
import { PdfiumRuntime } from '../runtime/components/pdfiumRuntime';
import { inspectPdf } from '../platform/windows/nativePrinter';

async function main(): Promise<void> {
    if (process.platform !== 'win32' || process.arch !== 'x64') {
        throw new Error(
            'PDFium inspection is currently supported only on Windows x64.'
        );
    }

    const inputPath = process.argv[2];

    if (!inputPath) {
        throw new Error(
            'Usage: npm run pdfium:inspect -- <absolute-or-relative-pdf-path>'
        );
    }

    const pdfPath = path.resolve(process.cwd(), inputPath);
    const runtimePath = path.resolve(
        process.cwd(),
        '.dev-runtime',
        'runtime'
    );

    const runtimeManager = new RuntimeManager(runtimePath);
    runtimeManager.register(new PdfiumRuntime());

    process.stdout.write('Checking PDFium runtime...\n');

    const pdfiumDllPath = await runtimeManager.ensure('pdfium');

    process.stdout.write('Loading PDFium in Native Addon...\n');

    const result = inspectPdf(pdfiumDllPath, pdfPath);

    process.stdout.write(
        `PDFium loaded successfully. Pages: ${result.pageCount}\n`
    );

    for (const page of result.pages) {
        process.stdout.write(
            `Page ${page.number}: ${page.width.toFixed(2)} x ` +
            `${page.height.toFixed(2)} pt\n`
        );
    }
}

main().catch((error: unknown) => {
    process.stderr.write(
        `PDFium inspection failed: ${
            error instanceof Error ? error.message : String(error)
        }\n`
    );

    process.exitCode = 1;
});
