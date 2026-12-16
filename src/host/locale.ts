import * as vscode from 'vscode';
import { createTranslator, resolveLocale, type Locale, type Translator } from '../shared/i18n';

export function getLocale(): Locale {
  const setting = vscode.workspace.getConfiguration('gitRebased').get<string>('language', 'auto');
  return resolveLocale(vscode.env.language, setting);
}

export function getTranslator(): Translator {
  return createTranslator(getLocale());
}

export function setting<T>(key: string, defaultValue: T): T {
  return vscode.workspace.getConfiguration('gitRebased').get<T>(key, defaultValue);
}

export function editorTabSize(): number {
  const size = vscode.workspace.getConfiguration('editor').get<number>('tabSize', 4);
  return typeof size === 'number' && size > 0 ? Math.min(size, 8) : 4;
}
