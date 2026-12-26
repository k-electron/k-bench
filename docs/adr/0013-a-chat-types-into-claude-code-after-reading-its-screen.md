# A Chat types into Claude Code after reading its screen

A Chat sends the owner's message by typing it into the Claude Code running in the Session, the way the owner would. The Session stays a real Claude Code in a real terminal ([ADR 0005](0005-k-bench-launches-claude-code.md)), and the owner can move between the Chat and the terminal at any moment and find the same conversation.

Typing is only safe at Claude Code's prompt box. In a permission prompt or a menu, the same keys would pick an option. No hook says when a menu opens, so k-bench reads the terminal's screen just before it types and looks for the prompt box it knows, with the cursor in it. If it sees anything else, or the Session is Waiting, it types nothing, and the Chat offers the way back to the terminal instead of an input. So when a later Claude Code draws its prompt box differently, a Chat becomes read-only rather than typing in the wrong place.

The conversation itself is read from Claude Code's transcript file, not from the screen.

## Considered Options

- **Running Claude Code without its terminal**, through its SDK or its JSON streaming mode. Messages and questions would arrive as data, with nothing to read off a screen. But there would be no terminal to go back to, and k-bench would have to rebuild everything Claude Code shows, and keep up with it.
- **Trusting the hooks alone.** They say when Claude Code asks for permission or asks a question, but not when the owner opened a menu such as `/model`, or left the prompt box in shell mode.
- **Answering prompts from the Chat too.** Each kind of prompt has its own keys, which change between releases, and a wrong guess approves something. The terminal already does it right.

## Consequences

- There is a moment between reading the screen and typing in which a prompt could open. k-bench keeps it to a few milliseconds but can't close it.
- Text goes in as pastes, so nothing in a message can press a key, and one short line at a time, because Claude Code marks a longer paste as pasted text for Claude.
- Text the owner left in the terminal's prompt box is put aside with Claude Code's own stash key (Ctrl+S) while a message is sent, and comes back. Claude Code keeps only one text aside, so with another there already, nothing is typed.
- Claude Code never confirms a message. The Chat shows one as sent only once it is in the transcript, says so if that doesn't happen, and never sends it again by itself.
