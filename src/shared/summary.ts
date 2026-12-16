import { createTranslator, type Locale } from './i18n';
import type { OperationSummary } from './protocol';

/** Localized one-line description of the Git operation in progress. */
export function formatOperationSummary(locale: Locale, summary: OperationSummary): string {
  const t = createTranslator(locale);
  switch (summary.type) {
    case 'merge':
      return t('summary.merging', { theirs: summary.theirs, ours: summary.ours });
    case 'rebase':
      return t('summary.rebasing', { branch: summary.branch, onto: summary.onto });
    case 'cherryPick':
      return t('summary.cherryPicking', { commit: summary.commit, branch: summary.branch });
    case 'revert':
      return t('summary.reverting', { commit: summary.commit, branch: summary.branch });
    case 'am':
      return t('summary.applyingPatch', { patch: summary.patch, branch: summary.branch });
    case 'generic':
      return t('summary.generic', { branch: summary.branch });
    case 'none':
      return '';
  }
}
