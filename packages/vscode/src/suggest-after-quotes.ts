import * as vscode from 'vscode';

/**
 * Whether a change is the pair of quotes that auto insertion adds after an
 * attribute name and `=`, such as `@name=""`. `textBefore` is the text on the
 * same line before the change.
 */
export function isQuotesAfterEquals(
  textBefore: string,
  text: string,
  rangeLength: number,
): boolean {
  return rangeLength === 0 && (text === '""' || text === "''") && textBefore.endsWith('=');
}

/**
 * Whether any completion provider has items at `position`. An argument whose
 * type has no values to offer, such as a `number`, has none.
 *
 * Items of kind `Text` are left out. They are VS Code's word-based
 * suggestions, the words in the file, which it adds when no other provider
 * has items, and which the suggestion list does not show in a string.
 */
export async function hasCompletions(
  document: vscode.TextDocument,
  position: vscode.Position,
): Promise<boolean> {
  let list = await vscode.commands.executeCommand<vscode.CompletionList | undefined>(
    'vscode.executeCompletionItemProvider',
    document.uri,
    position,
  );
  return (list?.items ?? []).some((item) => item.kind !== vscode.CompletionItemKind.Text);
}

// Opens the suggestion list at `position`, unless it would only say that
// there are no suggestions, or the document or cursor changed in the
// meantime.
async function suggestIfAny(editor: vscode.TextEditor, position: vscode.Position): Promise<void> {
  let version = editor.document.version;
  if (!(await hasCompletions(editor.document, position))) return;
  if (editor.document.version !== version || !editor.selection.active.isEqual(position)) return;
  await vscode.commands.executeCommand('editor.action.triggerSuggest');
}

/**
 * Opens the suggestion list after auto insertion adds quotes for an attribute
 * value, with the cursor between them, when there is something to suggest.
 *
 * Volar's auto insertion (`activateAutoInsertion`) adds the quotes when `=` is
 * typed after an attribute name. It inserts them as a snippet, which does not
 * open suggestions the way typing a `"` does, so the values for an argument
 * such as `@name` would not be offered until the quotes were typed again.
 */
export function activateSuggestAfterQuotes(languageIds: string[]): vscode.Disposable {
  // Stops waiting for the cursor after the last quotes that were added.
  let stopWaiting: (() => void) | undefined;

  let changes = vscode.workspace.onDidChangeTextDocument(({ document, contentChanges, reason }) => {
    // `reason` is only set for undo and redo.
    if (reason !== undefined || contentChanges.length !== 1) return;
    if (!languageIds.includes(document.languageId)) return;

    let [change] = contentChanges;
    let start = change.range.start;
    let textBefore = document.lineAt(start.line).text.slice(0, start.character);
    if (!isQuotesAfterEquals(textBefore, change.text, change.rangeLength)) return;

    // The cursor only moves between the quotes after this event. It first
    // moves past both quotes and then back between them, so wait until it
    // gets there, for a short time at most.
    stopWaiting?.();
    let between = start.translate(0, 1);
    let listener = vscode.window.onDidChangeTextEditorSelection(({ textEditor, selections }) => {
      if (textEditor.document !== document) return;
      let [selection] = selections;
      if (selections.length === 1 && selection?.isEmpty && selection.active.isEqual(between)) {
        stop();
        void suggestIfAny(textEditor, between);
      }
    });
    let timeout = setTimeout(stop, 500);
    function stop(): void {
      clearTimeout(timeout);
      listener.dispose();
      if (stopWaiting === stop) stopWaiting = undefined;
    }
    stopWaiting = stop;
  });

  return new vscode.Disposable(() => {
    changes.dispose();
    stopWaiting?.();
  });
}
