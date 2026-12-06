
import * as vscode from 'vscode';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export function printText(
    text: string,
    documentName: string
): Promise<void> {
    return new Promise((resolve, reject) => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), 'typewriter-print-')
        );

        const textPath = path.join(tempDir, 'document.txt');
        const scriptPath = path.join(tempDir, 'print.ps1');

        fs.writeFileSync(textPath, text, 'utf8');

        const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$text = [System.IO.File]::ReadAllText(
    $args[0],
    [System.Text.Encoding]::UTF8
)

$document = New-Object System.Drawing.Printing.PrintDocument
$document.DocumentName = $args[1]

$document.add_PrintPage({
    param($sender, $e)

    $font = New-Object System.Drawing.Font(
        "Consolas",
        10,
        [System.Drawing.FontStyle]::Regular
    )

    $brush = [System.Drawing.Brushes]::Black
    $margin = 50
    $lineHeight = $font.GetHeight($e.Graphics)

    $script:lines = $text -split "\`r?\`n"
    $script:lineIndex = if ($null -eq $script:lineIndex) { 0 } else { $script:lineIndex }

    $y = $margin

    while ($script:lineIndex -lt $script:lines.Count) {
        $line = $script:lines[$script:lineIndex]

        if ($y + $lineHeight -gt $e.MarginBounds.Bottom) {
            $e.HasMorePages = $true
            $font.Dispose()
            return
        }

        $e.Graphics.DrawString(
            $line,
            $font,
            $brush,
            [single]$margin,
            [single]$y
        )

        $y += $lineHeight
        $script:lineIndex++
    }

    $script:lineIndex = 0
    $e.HasMorePages = $false
    $font.Dispose()
})

$dialog = New-Object System.Windows.Forms.PrintDialog
$dialog.Document = $document
$dialog.UseEXDialog = $true

try {
    if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        $document.Print()
    }
}
finally {
    $document.Dispose()
    $dialog.Dispose()
}
`;

        fs.writeFileSync(scriptPath, script, 'utf8');

        const child = spawn(
            'powershell.exe',
            [
                '-NoProfile',
                '-STA',
                '-ExecutionPolicy',
                'Bypass',
                '-File',
                scriptPath,
                textPath,
                documentName || 'Untitled'
            ],
            {
                windowsHide: false,
                stdio: 'ignore'
            }
        );

        child.on('error', (error) => {
            cleanup();
            reject(error);
        });

        child.on('close', (code) => {
            cleanup();

            if (code === 0) {
                resolve();
            } else {
                reject(new Error(`PowerShell завершился с кодом ${code}`));
            }
        });

        function cleanup() {
            try {
                fs.rmSync(tempDir, { recursive: true, force: true });
            } catch {
                // Игнорируем ошибку удаления временных файлов.
            }
        }
    });
}
