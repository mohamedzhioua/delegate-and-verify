import claude from './claude.mjs';
import codex from './codex.mjs';
import { others } from './others.mjs';

// To add a tool: copy codex.mjs, change the start command and how its output is read, and add it here.
export const adapters = { codex, claude, ...others };

// `--to command -- <program> <arguments>`: any other agent. The brief goes to stdin,
// or to a file whose path replaces {brief}, or into an argument in place of {task}.
export function commandAdapter(command) {
  return {
    id: 'command',
    name: command[0].split(/[\\/]/).pop(), // never a full path: it can hold the name of a user
    program: command[0],
    plainText: true,
    takesBriefFile: command.some((part) => /\{(brief|task)\}/.test(part)),
    takesTaskArgument: command.some((part) => part.includes('{task}')),
    args: ({ briefPath, task }) => command.slice(1).map((part) => part.replace(/\{(brief|task)\}/g, (_, name) => (name === 'brief' ? briefPath : task))),
  };
}
