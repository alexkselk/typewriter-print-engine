
import * as vscode from 'vscode';
import { printText } from './print';

export function activate(context: vscode.ExtensionContext) {
    const printCommand = vscode.commands.registerCommand(
        'typewriter-print.printText',
        async () => {
            const editor = vscode.window.activeTextEditor;

            if (!editor) {
                vscode.window.showWarningMessage(
                    'TypeWriter Print: No active text editor.'
                );
                return;
            }

            try {
                await printText(
                    editor.document.getText(),
                    editor.document.fileName
                );
            } catch (error) {
                vscode.window.showErrorMessage(
                    `TypeWriter Print: ${String(error)}`
                );
            }
        }
    );

    context.subscriptions.push(printCommand);
}

export function deactivate() {}
