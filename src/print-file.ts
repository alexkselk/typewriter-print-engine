
import { request } from 'http';
import { readFile, writeFile } from 'fs/promises';
import { resolve } from 'path';
import { PrintEngine } from './core/engine';

interface JobResponse {
    id: string;
    status: string;
}

interface PrintResponse {
    id: string;
    status: string;
    error?: {
        code: string;
        message: string;
    };
}

function postJson<T>(
    port: number,
    pathname: string,
    body: unknown
): Promise<T> {
    return new Promise((resolveRequest, rejectRequest) => {
        const payload = JSON.stringify(body);

        const req = request({
            hostname: '127.0.0.1',
            port,
            path: pathname,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload)
            }
        }, response => {
            const chunks: Buffer[] = [];

            response.on('data', chunk => {
                chunks.push(Buffer.from(chunk));
            });

            response.on('end', () => {
                const responseText = Buffer.concat(chunks).toString('utf8');

                let result: unknown;

                try {
                    result = JSON.parse(responseText);
                } catch {
                    rejectRequest(
                        new Error(`Invalid server response: ${responseText}`)
                    );
                    return;
                }

                const statusCode = response.statusCode ?? 500;

                if (statusCode < 200 || statusCode >= 300) {
                    const error = result as { error?: string };

                    rejectRequest(
                        new Error(error.error ?? responseText)
                    );
                    return;
                }

                resolveRequest(result as T);
            });
        });

        req.on('error', rejectRequest);
        req.end(payload);
    });
}

async function main(): Promise<void> {
    const suppliedPath = process.argv[2];

    const filePath = suppliedPath
        ? resolve(suppliedPath)
        : resolve(process.cwd(), 'TypeWriter-print-test.txt');

    if (!suppliedPath) {
        await writeFile(
            filePath,
            [
                'TypeWriter Print Engine',
                '',
                'Physical printing test.',
                'Проверка печати русского текста.',
                '0123456789'
            ].join('\r\n'),
            'utf8'
        );
    }

    const content = await readFile(filePath, 'utf8');

    if (!content.trim()) {
        throw new Error('The file is empty.');
    }

    process.stdout.write(`File: ${filePath}\n`);

    const engine = new PrintEngine({
        host: '127.0.0.1',
        port: 0
    });

    const address = await engine.start();

    try {
        process.stdout.write('Creating print job...\n');

        const job = await postJson<JobResponse>(
            address.port,
            '/api/v1/jobs',
            {
                document: {
                    content,
                    format: 'text'
                }
            }
        );

        if (job.status !== 'ready') {
            throw new Error(
                `Document processing failed. Job status: ${job.status}`
            );
        }

        process.stdout.write('Sending document to Windows printer...\n');

        const result = await postJson<PrintResponse>(
            address.port,
            `/api/v1/jobs/${encodeURIComponent(job.id)}/print`,
            {}
        );

        if (result.status !== 'completed') {
            throw new Error(
                `Printing did not complete. Job status: ${result.status}`
            );
        }

        process.stdout.write(
            'Windows print operation completed successfully.\n'
        );
        process.stdout.write(
            'Check the physical printer for the printed page.\n'
        );
    } finally {
        await engine.stop();
    }
}

main().catch(error => {
    process.stderr.write(
        `Print test failed: ${
            error instanceof Error ? error.message : String(error)
        }\n`
    );

    process.exitCode = 1;
});
