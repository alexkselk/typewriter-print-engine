
import { createHash } from 'crypto';
import { createWriteStream } from 'fs';
import * as fs from 'fs/promises';
import * as https from 'https';
import * as path from 'path';
import * as tar from 'tar';

import {
    RuntimeComponent,
    RuntimeProgressReporter
} from '../runtimeManager';

interface PdfiumMetadata {
    version: string;
    sha256: string;
    dllRelativePath: string;
}

export class PdfiumRuntime implements RuntimeComponent {
    readonly id = 'pdfium';

    private readonly version = '160.0.8193.0';
    private readonly archiveName = 'pdfium-win-x64.tgz';

    private readonly sha256 =
        '7af887b8d1644395b5b2f536c67e58c8901e6cd5d3ae78b6d1aa94e6cb92017f';

    private readonly downloadUrl =
        'https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8193/pdfium-win-x64.tgz';

    async ensure(
        runtimePath: string,
        reportProgress: RuntimeProgressReporter
    ): Promise<string> {
        this.assertSupportedPlatform();

        const componentsPath = path.join(runtimePath, 'components');
        const componentPath = path.join(componentsPath, 'pdfium');
        const versionPath = path.join(componentPath, this.version);

        await fs.mkdir(componentPath, { recursive: true });

        reportProgress({
            status: 'checking',
            stage: 'Checking PDFium installation',
            percent: null,
            artifact: 'PDFium'
        });

        const installedPath = await this.getInstalledDllPath(versionPath);

        if (installedPath) {
            return installedPath;
        }

        await fs.rm(versionPath, {
            recursive: true,
            force: true
        });

        const archivePath = path.join(
            componentPath,
            `download-${this.version}.tgz`
        );

        const stagingPath = path.join(
            componentPath,
            `staging-${this.version}`
        );

        await fs.rm(archivePath, { force: true });
        await fs.rm(stagingPath, {
            recursive: true,
            force: true
        });

        try {
            reportProgress({
                status: 'downloading',
                stage: 'Downloading PDFium',
                percent: 0,
                artifact: this.archiveName
            });

            const downloadedHash = await this.downloadArchive(
                this.downloadUrl,
                archivePath,
                reportProgress
            );

            if (downloadedHash !== this.sha256) {
                throw new Error(
                    [
                        'PDFium archive SHA-256 mismatch.',
                        `Expected: ${this.sha256}`,
                        `Received: ${downloadedHash}`
                    ].join('\n')
                );
            }

            reportProgress({
                status: 'verifying',
                stage: 'Archive checksum verified',
                percent: 100,
                artifact: this.archiveName
            });

            await fs.mkdir(stagingPath, { recursive: true });

            reportProgress({
                status: 'verifying',
                stage: 'Extracting PDFium',
                percent: null,
                artifact: this.archiveName
            });

            await tar.x({
                file: archivePath,
                cwd: stagingPath
            });

            const dllRelativePath = await this.findPdfiumDll(
                stagingPath
            );

            if (!dllRelativePath) {
                throw new Error(
                    'PDFium archive does not contain bin/pdfium.dll.'
                );
            }

            const metadata: PdfiumMetadata = {
                version: this.version,
                sha256: this.sha256,
                dllRelativePath
            };

            await fs.writeFile(
                path.join(stagingPath, '.typewriter-pdfium.json'),
                JSON.stringify(metadata, null, 2),
                'utf8'
            );

            await fs.rename(stagingPath, versionPath);

            await fs.rm(archivePath, { force: true });

            const finalDllPath = path.join(
                versionPath,
                dllRelativePath
            );

            reportProgress({
                status: 'ready',
                stage: 'PDFium installed',
                percent: 100,
                artifact: 'PDFium'
            });

            return finalDllPath;
        } catch (error) {
            await fs.rm(archivePath, { force: true });
            await fs.rm(stagingPath, {
                recursive: true,
                force: true
            });

            throw error;
        }
    }

    async remove(
        runtimePath: string,
        reportProgress: RuntimeProgressReporter
    ): Promise<void> {
        const componentPath = path.join(
            runtimePath,
            'components',
            'pdfium'
        );

        reportProgress({
            stage: 'Removing PDFium',
            percent: null,
            artifact: 'PDFium'
        });

        await fs.rm(componentPath, {
            recursive: true,
            force: true
        });

        reportProgress({
            status: 'not-installed',
            stage: 'PDFium removed',
            percent: 100,
            artifact: 'PDFium'
        });
    }

    private assertSupportedPlatform(): void {
        if (process.platform !== 'win32') {
            throw new Error(
                `PDFium runtime is not configured for platform: ${process.platform}`
            );
        }

        if (process.arch !== 'x64') {
            throw new Error(
                `PDFium runtime is not configured for architecture: ${process.arch}`
            );
        }
    }

    private async getInstalledDllPath(
        versionPath: string
    ): Promise<string | undefined> {
        try {
            const metadataPath = path.join(
                versionPath,
                '.typewriter-pdfium.json'
            );

            const rawMetadata = await fs.readFile(
                metadataPath,
                'utf8'
            );

            const metadata = JSON.parse(rawMetadata) as PdfiumMetadata;

            if (
                metadata.version !== this.version ||
                metadata.sha256 !== this.sha256 ||
                !metadata.dllRelativePath
            ) {
                return undefined;
            }

            const dllPath = path.join(
                versionPath,
                metadata.dllRelativePath
            );

            await fs.access(dllPath);

            return dllPath;
        } catch {
            return undefined;
        }
    }

    private async findPdfiumDll(
        rootPath: string
    ): Promise<string | undefined> {
        const candidates = [
            path.join('bin', 'pdfium.dll'),
            path.join('pdfium-win-x64', 'bin', 'pdfium.dll')
        ];

        for (const relativePath of candidates) {
            try {
                await fs.access(path.join(rootPath, relativePath));
                return relativePath;
            } catch {
                // Проверяем следующий вариант расположения.
            }
        }

        return undefined;
    }

    private async downloadArchive(
        url: string,
        destination: string,
        reportProgress: RuntimeProgressReporter,
        redirectCount = 0
    ): Promise<string> {
        if (redirectCount > 5) {
            throw new Error('Too many redirects while downloading PDFium.');
        }

        return new Promise<string>((resolve, reject) => {
            const request = https.get(url, response => {
                const statusCode = response.statusCode ?? 0;

                if (
                    statusCode >= 300 &&
                    statusCode < 400 &&
                    response.headers.location
                ) {
                    const redirectedUrl = new URL(
                        response.headers.location,
                        url
                    );

                    response.resume();

                    if (redirectedUrl.protocol !== 'https:') {
                        reject(
                            new Error(
                                'PDFium download redirect must use HTTPS.'
                            )
                        );
                        return;
                    }

                    this.downloadArchive(
                        redirectedUrl.toString(),
                        destination,
                        reportProgress,
                        redirectCount + 1
                    ).then(resolve, reject);

                    return;
                }

                if (statusCode !== 200) {
                    response.resume();

                    reject(
                        new Error(
                            `PDFium download failed with HTTP ${statusCode}.`
                        )
                    );

                    return;
                }

                const totalBytes = Number(
                    response.headers['content-length'] ?? 0
                );

                let receivedBytes = 0;

                const hash = createHash('sha256');
                const output = createWriteStream(destination);

                let settled = false;

                const fail = (error: Error): void => {
                    if (settled) {
                        return;
                    }

                    settled = true;
                    output.destroy();
                    reject(error);
                };

                response.on('data', (chunk: Buffer) => {
                    hash.update(chunk);
                    receivedBytes += chunk.length;

                    const percent = totalBytes > 0
                        ? Math.min(
                            99,
                            Math.floor(
                                (receivedBytes / totalBytes) * 100
                            )
                        )
                        : null;

                    reportProgress({
                        status: 'downloading',
                        stage: 'Downloading PDFium',
                        percent,
                        artifact: this.archiveName
                    });
                });

                response.on('error', fail);
                output.on('error', fail);

                output.on('finish', () => {
                    if (settled) {
                        return;
                    }

                    settled = true;

                    output.close(error => {
                        if (error) {
                            reject(error);
                            return;
                        }

                        resolve(hash.digest('hex'));
                    });
                });

                response.pipe(output);
            });

            request.setTimeout(120_000, () => {
                request.destroy(
                    new Error('PDFium download timed out.')
                );
            });

            request.on('error', reject);
        });
    }
}
