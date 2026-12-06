
import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext) {
    const command = vscode.commands.registerCommand(
        'typewriter-print.print',
        () => {
            vscode.window.showInformationMessage('TypeWriter Print is running.');
        }
    );

    context.subscriptions.push(command);
}

export function deactivate() {}
