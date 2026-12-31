import claude from './claude.mjs';
import codex from './codex.mjs';
import documented from './documented.mjs';

// How the task goes in: to stdin, or to a file whose path replaces {brief}, or into an argument in place of {task}.
const taskInput = (parts) => ({
  takesBriefFile: parts.some((part) => /\{(brief|task)\}/.test(part)),
  takesTaskArgument: parts.some((part) => part.includes('{task}')),
});
const fill = (parts, values) => parts.map((part) => part.replace(/\{(\w+)\}/g, (all, name) => (Object.hasOwn(values, name) ? values[name] : all)));
const option = (name, value) => (!value ? [] : name.endsWith('=') ? [name + value] : [name, value]);

function documentedAdapter({ edit, question, model, effort, ...agent }) {
  return {
    ...agent, // docs and risk come with it: only an agent that we have not run has them
    plainText: true,
    ...taskInput(edit),
    noQuestion: !question,
    noModel: !model,
    noEffort: !effort,
    args: (job) => [...fill(job.readOnly ? question : edit, { brief: job.briefPath, task: job.task, run: job.runDir }), ...option(model, job.model), ...option(effort, job.effort)],
  };
}

// To add an agent, add its line to documented.mjs. One whose output must be read gets its own file, like codex.mjs.
export const adapters = { codex, claude, ...Object.fromEntries(documented.map((agent) => [agent.id, documentedAdapter(agent)])) };

// `--to command -- <program> <arguments>`: any other agent.
export function commandAdapter(command) {
  return {
    id: 'command',
    name: command[0].split(/[\\/]/).pop(), // never a full path: it can hold the name of a user
    program: command[0],
    plainText: true,
    ...taskInput(command),
    args: ({ briefPath, task }) => fill(command.slice(1), { brief: briefPath, task }),
  };
}
