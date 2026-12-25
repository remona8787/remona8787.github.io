// Stops a push that would leave out work someone else already put on source (CLAUDE.md).
import { execFileSync } from 'node:child_process'
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim()
git('fetch', '-q', 'origin', '+refs/heads/source:refs/remotes/origin/source')
const missing = git('log', '--format=%h %an %cr: %s', 'HEAD..origin/source'), dirty = git('status', '--porcelain')
if (missing) { console.error('origin/source에 이 브랜치에 없는 커밋이 있습니다. git merge origin/source 뒤 다시 시험하세요.\n' + missing); process.exit(1) }
if (dirty) { console.error('커밋하지 않은 변경이 있습니다.\n' + dirty); process.exit(1) }
console.log('origin/source의 모든 커밋이 들어 있습니다. 새 커밋:\n' + (git('log', '--oneline', 'origin/source..HEAD') || '(없음)'))
