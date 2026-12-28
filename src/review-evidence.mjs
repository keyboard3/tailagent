import {finalReplyId} from './gateway.mjs'

const checksByCommand = [
  ['测试', /^(?:(?:npm|pnpm|yarn|bun) (?:run )?test(?::[\w-]+)*|node --test(?: [\w./\\*][\w./\\*-]*)*|(?:python3? -m )?pytest(?: [\w./\\][\w./\\-]*)*|(?:npx )?(?:vitest run|jest)|cargo test|go test \.\/\.\.\.)$/],
  ['构建', /^(?:(?:npm|pnpm|yarn|bun) (?:run )?build|(?:npx )?vite build|cargo build|go build \.\/\.\.\.)$/],
  ['类型检查', /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:typecheck|type-check)|(?:npx )?(?:tsc|vue-tsc) --noEmit|cargo check)$/],
  ['Lint', /^(?:(?:npm|pnpm|yarn|bun) (?:run )?lint|(?:npx )?eslint \.|cargo clippy|ruff check \.)$/]
]

function visible(item){
  const moderation=item.moderation
  return !item.hidden&&!item.restricted&&
    (moderation?.display?moderation.display.mode==='show':!moderation?.moderated)
}

function checkState({status,exitCode}){
  if(!Number.isInteger(exitCode))return 'unknown'
  if(status==='completed'&&exitCode===0)return 'passed'
  if(status==='failed'&&exitCode!==0)return 'failed'
  return 'unknown'
}

export function reviewEvidence(turn,view){
  const checks=[]
  if(!turn||typeof turn.id!=='string'||!view||view.id!==turn.id||
      !visible(turn)||!Array.isArray(turn.items))return {checks}
  const replyId=turn.status==='completed'&&turn.error==null?finalReplyId(turn.items):undefined
  const hasReply=replyId&&view.items?.some(item=>item.id===replyId&&item.kind==='answer')
  const seen=new Set()
  for(const item of turn.items){
    if(item?.type!=='commandExecution'||typeof item.id!=='string'||!item.id||
        seen.has(item.id)||!visible(item)||typeof item.command!=='string')continue
    // Match the whole invocation. Composed or wrapped shell commands lack
    // independent exit status for the check they contain.
    const command=item.command.trim().replace(/^(npm|pnpm|yarn|npx)\.cmd /,'$1 ')
    const match=checksByCommand.find(([, pattern])=>pattern.test(command))
    if(!match)continue
    seen.add(item.id)
    checks.push({label:match[0],state:checkState(item)})
  }
  return {...(hasReply&&{replyId}),checks:checks.slice(-12),...(checks.length>12&&{checksLimited:true})}
}
