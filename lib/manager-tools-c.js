// Marketing and chased tasks. Same rules as the other tool files: WHEN each may
// run is TOOL_TIER in lib/manager-policy.js.
import { logAction } from './manager-actions';
import { marketingReport, listPosts, decidePost } from './manager-marketing';
import { assignTask, openTasks, closeTask } from './manager-chase';
import { financeBrief } from './finance-team';

const S = (props = {}, required = []) => ({ type: 'object', properties: props, required });
const str = (d) => ({ type: 'string', description: d });
const numb = (d) => ({ type: 'number', description: d });
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });

export const TOOLS_C = [
  T('finance_team_report', 'The latest report from the finance team: headline, what to do, and the detail. Use it for profit, books, cash, what we owe or anything financial he asks about. Say how old it is. For the owner only. Read only.'),
  T('marketing_report', 'Ad spend by channel, new leads by source and sales by how the customer reached us, against the days before. Use it for marketing, ads, leads or cost per lead. Read only.', S({ days: numb('Default 7.') })),
  T('marketing_posts', 'Posts, reels and ideas on the marketing list, those waiting for his decision first. Read them out one at a time. Read only.', S({ status: str('pending, approved, rejected, changes or published. Default all.') })),
  T('decide_marketing_post', 'Record HIS decision on one post: approve, reject, or changes with what to change. It publishes nothing and spends nothing. Proposed first, runs after his yes.', S({ post_id: numb('From marketing_posts.'), decision: { type: 'string', enum: ['approve', 'reject', 'changes'] }, note: str('What to change, or why not.') }, ['post_id', 'decision'])),
  T('assign_task', 'Give one staff member a task with a due date. They are texted, then chased while clocked in until it is done. Done at once.', S({ who: str('Staff name.'), title: str('The task, in one sentence, written to them.'), due_on: str('YYYY-MM-DD. Default today.') }, ['who', 'title'])),
  T('list_tasks', 'Open tasks: who, what, due, and how many days late. Read only.'),
  T('close_task', 'Close a task: done, or dropped. Done at once.', S({ task_id: numb(''), status: { type: 'string', enum: ['done', 'dropped'] }, outcome: str('How it ended.') }, ['task_id']))
];
export const TOOL_C_NAMES = new Set(TOOLS_C.map((t) => t.name));

export function readBackC(name, i = {}) {
  if (name === 'decide_marketing_post') return `${i.decision === 'changes' ? 'ask for changes to' : i.decision} marketing post number ${i.post_id}${i.note ? `: ${i.note}` : ''}`;
  return name;
}

export async function runToolC(name, input = {}, { dept = 'gm', caller = 'Owner' } = {}) {
  const said = (kind, summary) => logAction({ kind, summary, detail: { dept }, via: 'voice' });
  switch (name) {
    case 'finance_team_report': {
      if (caller !== 'Owner') return { error: 'The finance team reports to the owner only.' };
      return (await financeBrief()) || { error: 'The finance team has not filed a report yet.' };
    }
    case 'marketing_report': return marketingReport({ days: input.days });
    case 'marketing_posts': {
      const rows = await listPosts({ status: input.status, limit: 12 });
      return { posts: rows.map((p) => ({ id: p.id, brand: p.brand, channel: p.channel, title: p.title, caption: String(p.caption || '').slice(0, 220), plannedFor: p.planned_for, status: p.status, note: p.note })) };
    }
    case 'decide_marketing_post': {
      const r = await decidePost(input.post_id, { decision: input.decision, note: input.note, by: caller });
      if (r.ok) { r.said = `post ${r.id}, ${r.title}, is now ${r.status === 'changes' ? 'waiting for changes' : r.status}`; await said('marketing', r.said); }
      return r;
    }
    case 'assign_task': {
      const r = await assignTask({ who: input.who, title: input.title, dueOn: input.due_on });
      if (r.ok) { r.said = `task ${r.id} is with ${r.person}, due ${r.due}${r.texted ? ' and they have been texted' : `; they were not texted: ${r.why}`}`; await said('task', r.said); }
      return r;
    }
    case 'list_tasks': return { tasks: (await openTasks()).slice(0, 15).map((t) => ({ id: t.id, who: t.owner_name, task: t.title, due: t.due_on, daysLate: Math.max(0, Number(t.days_late)) })) };
    case 'close_task': {
      const r = await closeTask(input.task_id, { status: input.status, outcome: input.outcome });
      if (r.ok) { r.said = `task ${r.id} for ${r.owner_name} is closed`; await said('task', r.said); }
      return r;
    }
    default: return { error: 'Unknown tool.' };
  }
}
