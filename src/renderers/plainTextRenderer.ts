export interface RenderRequest {
    content: string;
}

export interface RenderedDocument {
    content: Buffer;
    mimeType: 'text/plain';
    encoding: 'utf-8';
}

export class PlainTextRenderer {
    readonly id = 'plain-text';

    render(request: RenderRequest): RenderedDocument {
        if (typeof request.content !== 'string') {
            throw new Error('Document content must be a string.');
        }

        if (request.content.length === 0) {
            throw new Error('Document content cannot be empty.');
        }

        // Windows-compatible line endings.
        const normalizedContent = request.content
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n')
            .replace(/\n/g, '\r\n');

        return {
            content: Buffer.from(normalizedContent, 'utf8'),
            mimeType: 'text/plain',
            encoding: 'utf-8'
        };
    }
}