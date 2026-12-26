#!/bin/sh
# A stand-in for Claude Code, so no test runs the real `claude`. The test harness copies it
# next to an empty `conversations` folder in each test instance and points the instance
# config's Claude Code program at the copy.
#
# It prints what it was started with (the folder it runs in, each argument, whether the
# advisor is turned off). `--settings` and its value are not printed as arguments: it prints
# the settings without their hooks or status line as one `claude-stub settings:` line
# instead, then the status line setting without its command as one `claude-stub status line
# setting:` line (`none` when there is none), and runs the
# settings' hook commands as Claude Code does, with the event's JSON on stdin (`session_id`,
# `hook_event_name` and the event's own fields). SessionStart runs at start (source
# `startup`, or `resume` for --resume) and on `clear`, its hooks in reverse order. Claude Code adds what a SessionStart
# or UserPromptSubmit hook prints to the conversation, so the stub prints that as
# `claude-stub context: <output>`; any other hook's output is dropped. A tool event's hooks
# run only when their group's `matcher` matches the tool's name, as in Claude Code: none,
# `""` or `*` matches every tool, a matcher of only letters, digits, `_`, `-`, spaces, `,`
# and `|` is a list of exact names, and anything else is an unanchored regular expression.
# An `ignore-settings` file beside it makes it ignore --settings, as Claude Code does when
# hooks can't run. It prints `claude-stub conversation: <id>` once the hooks have run.
# Each conversation's transcript is `conversations/<id>.jsonl`, in Claude Code's shape, and
# SessionStart's `transcript_path` names it. A `no-transcript-path` file beside the stub
# leaves `transcript_path` out, as Claude Code did before it had one, and a
# `misnamed-transcript-path` file makes it name a file not named for the conversation. Both
# are looked for each time SessionStart runs.
# Then it reads lines the way Claude Code reads messages. Each command runs its hooks before
# it prints its line, so the line says they have run:
#   exit N          quits with status N
#   bell            rings the terminal bell
#   clear           switches to a new conversation ID, as /clear does; like any conversation
#                   it is saved only once a message is sent
#   think           is a message whose turn stays open, running a Bash tool: UserPromptSubmit
#                   and PreToolUse run, and Stop doesn't, until the next message
#   ask-permission  asks permission to use Bash (PermissionRequest)
#   ask-question    asks the owner a question (PreToolUse for AskUserQuestion)
#   answer          the tool last asked about got its answer and finished (PostToolUse)
#   decline         the owner turned down, with Esc, what was asked: the turn is interrupted,
#                   and no hook runs
#   subagent-stop   a subagent uses a tool and finishes: PreToolUse and PostToolUse carrying
#                   its `agent_id`, then SubagentStop
#   subagent-ask-permission
#                   a subagent asks permission to use Bash (PermissionRequest carrying its
#                   `agent_id`)
#   statusline JSON runs the settings' status line command with JSON on stdin, as Claude
#                   Code does, and prints what it printed as `claude-stub statusline:
#                   <output>` (nothing after the colon when there is no status line)
#   print N         prints a `claude-stub printing` line every quarter second for N seconds,
#                   then `claude-stub printed`, running no hooks: a tool's output in a turn,
#                   or one of the redraws Claude Code makes now and then between turns
#   transcript SECTION
#                   appends one section of a made-up ready-made transcript to the
#                   conversation's file, which saves it, then prints `claude-stub wrote
#                   transcript SECTION`. Sections: `basic`, two short turns with a long
#                   bookkeeping line and an entry type k-bench doesn't know; `tools`, one
#                   turn of thinking and tool calls (see write_section_tools);
#                   `many_turns`, 45 turns asking `made-up question 1` to `made-up
#                   question 45`, each with a long reply, enough for three pages;
#                   `markdown`, one turn whose reply is Markdown, with a heading, a list,
#                   a code block, a quote holding a code block, a web address, a file
#                   path and text that would be HTML; `links`, one turn whose thinking,
#                   tool call and its output hold web addresses and a file path; `tagged`,
#                   what Claude Code records in tags: a skill, its own commands, a shell
#                   command, pasted text, a background task's notice, reminders and a
#                   compaction; `asked`, a question and a plan with the owner's answers
#   shrink-transcript
#                   empties the conversation's file, as if it were replaced, then prints
#                   `claude-stub shrank transcript`
#   prompt-box      from now on takes messages, and these commands, in a prompt box drawn as
#                   Claude Code draws its own (`fake-prompt-box.cjs`), rather than line by
#                   line. While something is asked, or a menu is open, there is none.
#                   Esc in it interrupts a turn left open by `think`, and a message sent
#                   during one is queued. A `prompt-box` file beside the stub does the same
#                   from the start
#   menu            opens a menu, which hides the prompt box until `answer`
#   field           opens a dialog with a text field of its own, until `answer`
#   take-queued     Claude Code takes the messages queued so far into the open turn
#   finish          the open turn ends (Stop); a queued message then starts the next
#   (other)         is a message, one whole turn: UserPromptSubmit runs, the conversation is
#                   saved, as Claude Code does once the first message is sent, with the
#                   message and a made-up reply ("Made-up reply to: <message>") appended to
#                   its transcript, the stub answers "claude-stub heard: <message>", and Stop
#                   runs
# It fails as Claude Code does: --resume of a conversation it never saved, and --session-id
# of one it did save, each exit 1.

# Absolute, as Claude Code's `transcript_path` is.
here=$(cd "$(dirname "$0")" && pwd)
saved="$here/conversations"
mkdir -p "$saved"

echo "claude-stub cwd: $(pwd)"
echo "claude-stub advisor tool disabled: ${CLAUDE_CODE_DISABLE_ADVISOR_TOOL:-unset}"
previous=
resume=
fresh=
settings=
for arg in "$@"; do
  case $previous in
    --resume) resume=$arg ;;
    --session-id) fresh=$arg ;;
    --settings) settings=$arg ;;
  esac
  [ "$arg" != --settings ] && [ "$previous" != --settings ] &&
    echo "claude-stub arg: $arg"
  previous=$arg
done
[ -e "$here/ignore-settings" ] && settings=

# The settings $1 with the key $2 removed; unchanged when they have no such key.
without() {
  printf '%s' "$1" | plutil -remove "$2" -o - - 2>/dev/null || printf '%s' "$1"
}

if [ -n "$settings" ]; then
  echo "claude-stub settings: $(without "$(without "$settings" hooks)" statusLine)"
  if printf '%s' "$settings" | plutil -extract statusLine raw -o - - >/dev/null 2>&1; then
    echo "claude-stub status line setting: $(printf '%s' "$settings" |
      plutil -remove statusLine.command -o - - | plutil -extract statusLine json -o - -)"
  else
    echo "claude-stub status line setting: none"
  fi
fi

# Whether a hook group's matcher $1 matches the tool name $2.
matches() {
  case $1 in
    "" | "*") return 0 ;;
    *[!A-Za-z0-9_\ ,\|-]*) printf '%s' "$2" | grep -Eq -- "$1" ;;
    *)
      for name in $(printf '%s' "$1" | tr '|,' '  '); do
        [ "$name" = "$2" ] && return 0
      done
      return 1
      ;;
  esac
}

# Runs every hook command the settings give for the event $1, with the JSON $2 on stdin,
# and reports what a hook prints when Claude Code would add it to the conversation. For a
# tool event, $3 is the tool's name, which each group's matcher is tested against. Claude
# Code runs an event's hooks in parallel, so k-bench must not depend on their order: a
# SessionStart's run last first here.
run_hooks() {
  [ -n "$settings" ] || return 0
  # Each hook to run, as <group>.<hook>.
  hooks=
  group=0
  while printf '%s' "$settings" |
    plutil -extract "hooks.$1.$group" raw -o - - >/dev/null 2>&1; do
    matcher=$(printf '%s' "$settings" |
      plutil -extract "hooks.$1.$group.matcher" raw -o - - 2>/dev/null)
    if [ -z "$3" ] || matches "$matcher" "$3"; then
      hook=0
      while printf '%s' "$settings" |
        plutil -extract "hooks.$1.$group.hooks.$hook.command" raw -o - - >/dev/null 2>&1; do
        if [ "$1" = SessionStart ]; then
          hooks="$group.$hook $hooks"
        else
          hooks="$hooks $group.$hook"
        fi
        hook=$((hook + 1))
      done
    fi
    group=$((group + 1))
  done
  for at in $hooks; do
    command=$(printf '%s' "$settings" |
      plutil -extract "hooks.$1.${at%.*}.hooks.${at#*.}.command" raw -o - -)
    output=$(printf '%s\n' "$2" | sh -c "$command")
    case $1 in
      SessionStart | UserPromptSubmit)
        [ -n "$output" ] && echo "claude-stub context: $output"
        ;;
    esac
  done
}

# Claude Code's SessionStart, with the source in $1.
session_start() {
  transcript="$saved/$id.jsonl"
  [ -e "$here/misnamed-transcript-path" ] && transcript="$saved/not-this-conversation.jsonl"
  field=$(printf ',"transcript_path":"%s"' "$transcript")
  [ -e "$here/no-transcript-path" ] && field=
  run_hooks SessionStart \
    "$(printf '{"session_id":"%s"%s,"hook_event_name":"SessionStart","source":"%s"}' "$id" "$field" "$1")"
}

# $1 as the inside of a JSON string: backslashes, quotes and newlines escaped.
json_text() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' |
    awk 'NR > 1 { printf "\\n" } { printf "%s", $0 }'
}

# Appends the lines $@ to the conversation's transcript, each ending in a newline, as Claude
# Code writes them. The first line written saves the conversation.
record() {
  printf '%s\n' "$@" >>"$saved/$id.jsonl"
}

# The owner's message $1, as Claude Code records it.
user_entry() {
  printf '{"type":"user","uuid":"%s","parentUuid":null,"isSidechain":false,"sessionId":"%s","userType":"external","promptSource":"typed","origin":{"kind":"human"},"message":{"role":"user","content":"%s"}}' \
    "$(uuidgen | tr 'A-Z' 'a-z')" "$id" "$(json_text "$1")"
}

# Claude's text $1, as Claude Code records it: one content block per line.
assistant_entry() {
  printf '{"type":"assistant","uuid":"%s","parentUuid":null,"isSidechain":false,"sessionId":"%s","message":{"id":"msg_stub","role":"assistant","type":"message","model":"claude-stub","content":[{"type":"text","text":"%s"}],"stop_reason":"end_turn"}}' \
    "$(uuidgen | tr 'A-Z' 'a-z')" "$id" "$(json_text "$1")"
}

# The ready-made transcript, in sections that each append on their own (`transcript
# SECTION`), so each test writes only what it reads. All of it is made up: no real names,
# hosts, paths or logins.

# Two short turns, with bookkeeping between them, one line of it longer than the
# Chat reader reads at a time, and an entry type k-bench doesn't know.
write_section_basic() {
  record \
    "$(user_entry "Please tidy the made-up notes.")" \
    "$(assistant_entry "Tidied the made-up notes.")" \
    "$(printf '{"type":"file-history-snapshot","messageId":"m-1","snapshot":{"padding":"%s"},"isSnapshotUpdate":false}' \
      "$(head -c 70000 /dev/zero | tr '\0' x)")" \
    '{"type":"ai-title","aiTitle":"Made-up title"}' \
    "$(user_entry "And the second list?")" \
    "$(assistant_entry "The second list is tidy too.")" \
    '{"type":"kb-unknown-entry","uuid":"x-1","parentUuid":null,"something":42}'
}

# Claude's tool call $1 (its ID) to the tool $2 with the input JSON $3.
tool_use_entry() {
  printf '{"type":"assistant","uuid":"%s","parentUuid":null,"isSidechain":false,"message":{"id":"msg_stub","role":"assistant","type":"message","content":[{"type":"tool_use","id":"%s","name":"%s","input":%s}],"stop_reason":"tool_use"}}' \
    "$(uuidgen | tr 'A-Z' 'a-z')" "$1" "$2" "$3"
}

# The result of the tool call $1, the JSON content $2 (a string or a list of blocks), with
# `is_error` $3 when given: a user entry, as Claude Code records it.
tool_result_entry() {
  error=
  [ -n "$3" ] && error=",\"is_error\":$3"
  printf '{"type":"user","uuid":"%s","parentUuid":null,"isSidechain":false,"toolUseResult":{},"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"%s","content":%s%s}]}}' \
    "$(uuidgen | tr 'A-Z' 'a-z')" "$1" "$2" "$error"
}

# One turn of tool calls: thinking with text and thinking without (as Claude Code mostly
# keeps it), a Bash call with output, a failing Read, an Edit, an Agent call with a line of
# the subagent's own conversation, a Bash call whose output is far longer than a Chat
# shows, bookkeeping, a message of a type k-bench doesn't know and a line that isn't JSON.
write_section_tools() {
  long=$(seq 1 3000 | awk '{ printf "made-up log line %d\\n", $1 }')
  record \
    "$(user_entry "Please check the made-up project.")" \
    '{"type":"assistant","uuid":"t-1","parentUuid":null,"message":{"id":"msg_stub","role":"assistant","content":[{"type":"thinking","thinking":"Made-up thinking about the project.","signature":"c2ln"}]}}' \
    '{"type":"assistant","uuid":"t-2","parentUuid":null,"message":{"id":"msg_stub","role":"assistant","content":[{"type":"thinking","thinking":"","signature":"c2ln"}]}}' \
    "$(tool_use_entry toolu_kb_bash Bash '{"command":"git status\ngit log -1","description":"Made-up check"}')" \
    "$(tool_result_entry toolu_kb_bash '"On branch made-up\nnothing to commit"' false)" \
    '{"type":"system","uuid":"s-1","parentUuid":null,"subtype":"turn_duration","durationMs":1000}' \
    "$(tool_use_entry toolu_kb_read Read '{"file_path":"/project/missing.txt"}')" \
    "$(tool_result_entry toolu_kb_read '"File does not exist."' true)" \
    "$(tool_use_entry toolu_kb_edit Edit '{"file_path":"/project/notes.txt","old_string":"first line\nold line\nlast line","new_string":"first line\nnew line\nlast line","replace_all":false}')" \
    "$(tool_result_entry toolu_kb_edit '"The made-up file has been updated."')" \
    "$(tool_use_entry toolu_kb_agent Agent '{"description":"Look around the made-up project","prompt":"Made-up task.","subagent_type":"Explore"}')" \
    '{"type":"assistant","uuid":"t-3","parentUuid":null,"isSidechain":true,"agentId":"made-up","message":{"id":"msg_sub","role":"assistant","content":[{"type":"text","text":"The subagent'"'"'s own made-up words."}]}}' \
    "$(tool_result_entry toolu_kb_agent '[{"type":"text","text":"Made-up agent summary."}]')" \
    '{"type":"kb-unknown-message","uuid":"x-2","parentUuid":null,"message":{"content":[{"type":"text","text":"Made-up news."}]}}' \
    '{"type":"user","message":{"role":"user","content":"this made-up line is cut off' \
    "$(tool_use_entry toolu_kb_long Bash '{"command":"cat made-up.log"}')" \
    "$(tool_result_entry toolu_kb_long "\"$long\"" false)" \
    "$(assistant_entry "Checked the made-up project.")"
}

# 45 turns, `made-up question 1` to `made-up question 45`, each answered at a length that
# wraps over several lines, so a Chat needs three pages, each taller than a Pane, and
# more than one read of the file for them.
write_section_many_turns() {
  turn=1
  while [ "$turn" -le 45 ]; do
    record \
      "$(user_entry "made-up question $turn")" \
      "$(assistant_entry "Made-up answer $turn:$(printf ' more made-up words%.0s' $(seq 80))")"
    turn=$((turn + 1))
  done
}

# One turn whose reply is Markdown: a heading, a list holding a file path, a TypeScript code
# block, a quote holding a shell code block, a web address and text that would be HTML. The reply's text is JSON-escaped here
# already, since it spans lines.
write_section_markdown() {
  record \
    "$(user_entry "Show me the made-up plan.")" \
    "$(printf '{"type":"assistant","uuid":"%s","parentUuid":null,"isSidechain":false,"sessionId":"%s","message":{"id":"msg_stub","role":"assistant","type":"message","model":"claude-stub","content":[{"type":"text","text":"%s"}],"stop_reason":"end_turn"}}' \
      "$(uuidgen | tr 'A-Z' 'a-z')" "$id" \
      '## Made-up plan\n\n- Tidy the made-up notes\n- Read notes/plan.md again\n\n```ts\nconst answer = 42;\n```\n\n> Run the made-up check:\n>\n> ```sh\n> echo made-up-check\n> ```\n\nThe made-up guide is at https://links.k-bench.test/guide and <b>not html</b> stays text.')"
}

# One turn whose thinking, a Bash call and its output hold web addresses, beside a file path.
write_section_links() {
  record \
    "$(user_entry "Where is the made-up report?")" \
    '{"type":"assistant","uuid":"l-1","parentUuid":null,"message":{"id":"msg_stub","role":"assistant","content":[{"type":"thinking","thinking":"The made-up notes are at https://links.k-bench.test/notes.","signature":"c2ln"}]}}' \
    "$(tool_use_entry toolu_kb_fetch Bash '{"command":"curl -s https://links.k-bench.test/status"}')" \
    "$(tool_result_entry toolu_kb_fetch '"Made-up report at https://links.k-bench.test/report, saved to /project/report.txt"' false)" \
    "$(assistant_entry "Found the made-up report.")"
}

# An entry of type user holding the text $1 as Claude Code writes its own, with $2, such as
# `"isMeta":true,`, among its fields. The text is JSON-escaped already.
tagged_entry() {
  printf '{"type":"user","uuid":"%s","parentUuid":null,"isSidechain":false,%s"message":{"role":"user","content":"%s"}}' \
    "$(uuidgen | tr 'A-Z' 'a-z')" "$2" "$1"
}

# What Claude Code records in tags, each in the shape it writes it.
write_section_tagged() {
  human='"origin":{"kind":"human"},'
  record \
    "$(tagged_entry '<command-message>made-up-skill</command-message>\n<command-name>/made-up-skill</command-name>\n<command-args>tidy the made-up list</command-args>' "$human")" \
    "$(tagged_entry 'Base directory for this skill: made-up instructions' '"isMeta":true,')" \
    "$(assistant_entry "Tidied the made-up list.")" \
    "$(tagged_entry '<local-command-caveat>Made-up caveat</local-command-caveat>' '"isMeta":true,')" \
    "$(tagged_entry '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>made-up</command-args>' '')" \
    "$(tagged_entry '<local-command-stdout>Set model to \u001b[1mMade-up 5\u001b[22m</local-command-stdout>' '')" \
    "$(tagged_entry '<bash-input>echo made-up</bash-input>' '')" \
    "$(tagged_entry '<bash-stdout>made-up shell output</bash-stdout><bash-stderr></bash-stderr>' '')" \
    "$(tagged_entry 'Look at <b>this</b>:\n\n<pasted_content id=\"4d8c\">\nmade-up line 1\nmade-up line 2\n</pasted_content id=\"4d8c\">\n<system-reminder>\nA made-up reminder\n</system-reminder>' "$human")" \
    "$(tagged_entry '<task-notification>\n<task-id>made-up</task-id>\n<status>completed</status>\n<summary>Made-up task completed</summary>\n</task-notification>' '"origin":{"kind":"task-notification"},')" \
    "$(tagged_entry '[Request interrupted by user]' '')" \
    "$(tagged_entry 'This session is being continued. Made-up summary.' '"isCompactSummary":true,')"
}

# Messages of the owner's own that mention the tags Claude Code writes, and a reminder for
# Claude alone, which shows nothing.
write_section_own_tags() {
  record \
    "$(user_entry 'Why does the log hold <bash-input>ls</bash-input> tags?')" \
    "$(user_entry '<local-command-stdout>made-up</local-command-stdout> is all it says')" \
    "$(user_entry '<task-notification>made-up</task-notification>')" \
    '{"type":"user","uuid":"r-1","parentUuid":null,"message":{"role":"user","content":[{"type":"text","text":"<system-reminder>A made-up reminder</system-reminder>"}]}}'
}

# One turn in which Claude uses a skill.
write_section_skill() {
  record \
    "$(user_entry "Tidy it as we do.")" \
    "$(tool_use_entry toolu_kb_skill Skill '{"skill":"made-up-skill"}')" \
    "$(tool_result_entry toolu_kb_skill '"Launching skill: made-up-skill"')" \
    "$(assistant_entry "Tidied it with the made-up skill.")"
}

# The owner interrupts a turn and starts another at once, all in one write.
write_section_interrupted_and_on() {
  record \
    "$(tagged_entry '[Request interrupted by user]' '')" \
    "$(user_entry "Do this made-up thing instead.")"
}

# A question the owner answered, and a plan they approved and one they turned down.
write_section_asked() {
  record \
    "$(user_entry "Plan the made-up trip.")" \
    "$(tool_use_entry toolu_kb_ask AskUserQuestion '{"questions":[{"question":"Which made-up city?","header":"City","multiSelect":false,"options":[{"label":"Northtown","description":"Cold"},{"label":"Southtown","description":"Warm"}]}]}')" \
    '{"type":"user","uuid":"q-1","parentUuid":null,"toolUseResult":{"answers":{"Which made-up city?":"Southtown"}},"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_kb_ask","content":"made-up answer"}]}}' \
    "$(tool_use_entry toolu_kb_plan1 ExitPlanMode '{"plan":"## First made-up plan"}')" \
    "$(tool_result_entry toolu_kb_plan1 '"No"' true)" \
    "$(tool_use_entry toolu_kb_plan2 ExitPlanMode '{"plan":"## Second made-up plan"}')" \
    "$(tool_result_entry toolu_kb_plan2 '"Yes"')" \
    "$(assistant_entry "Off to Southtown.")"
}

# Claude Code's UserPromptSubmit, for the message in $1.
prompt_submit() {
  prompt=$(json_text "$1")
  run_hooks UserPromptSubmit \
    "$(printf '{"session_id":"%s","hook_event_name":"UserPromptSubmit","prompt":"%s"}' "$id" "$prompt")"
}

# Claude Code's Stop, once a turn has ended.
turn_stop() {
  run_hooks Stop \
    "$(printf '{"session_id":"%s","transcript_path":"%s","hook_event_name":"Stop","stop_hook_active":false}' "$id" "$saved/$id.jsonl")"
}

# The queue operation $1 on the message $2, as Claude Code records it: `dequeue` doesn't say
# which message it took.
queue_entry() {
  content=
  [ "$1" != dequeue ] && content=$(printf ',"content":"%s"' "$(json_text "$2")")
  printf '{"type":"queue-operation","operation":"%s","timestamp":"%s","sessionId":"%s"%s}' \
    "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$id" "$content"
}

# Claude Code's tool event $1 for the tool $2, from the main agent or, given an agent ID in
# $3, from that subagent.
tool_event() {
  agent=
  [ -n "$3" ] && agent=$(printf ',"agent_id":"%s","agent_type":"general-purpose"' "$3")
  run_hooks "$1" \
    "$(printf '{"session_id":"%s","hook_event_name":"%s","tool_name":"%s","tool_input":{},"tool_use_id":"toolu_stub"%s}' \
      "$id" "$1" "$2" "$agent")" "$2"
}

if [ -n "$resume" ] && [ ! -e "$saved/$resume.jsonl" ]; then
  echo "No conversation found with session ID: $resume"
  exit 1
fi
if [ -n "$fresh" ] && [ -e "$saved/$fresh.jsonl" ]; then
  echo "Session ID $fresh is already in use."
  exit 1
fi
id=${resume:-$fresh}
if [ -n "$resume" ]; then session_start resume; else session_start startup; fi
echo "claude-stub conversation: $id"

echo "claude-stub ready"
[ -e "$here/prompt-box" ] && box=1
# The turn `think` left open, and the messages queued during it, one a line.
open_turn=
queued=
# Whether a tool `run-tools` started is still running.
running_tool=
# Whether something other than the prompt box takes the owner's keys.
asking=
cooked=$(stty -g)
# Reads the next line, or message, into $line.
next_line() {
  if [ -z "$box" ] || [ -n "$asking" ]; then
    stty "$cooked"
    IFS= read -r line
  else
    # Keys reach the box as they are, and output still ends its lines.
    stty -icanon -echo -icrnl -isig -ixon -iexten
    line=$("$here/fake-prompt-box" "$here/stashed-$$")
  fi
}
while next_line; do
  case $line in
    prompt-box) box=1 ;;
    interrupt)
      if [ -n "$open_turn" ]; then
        open_turn=
        record "$(tagged_entry '[Request interrupted by user]' '')"
        echo "claude-stub interrupted"
      else
        echo "claude-stub pressed Esc"
      fi
      ;;
    menu)
      asking=1
      # Claude Code hides the cursor over a menu, whose options have an ordinary space.
      printf '\033[?25l'
      echo "claude-stub menu"
      echo "❯ 1. Made-up option"
      ;;
    field)
      asking=1
      printf 'claude-stub field\n  Search settings: '
      ;;
    take-queued)
      printf '%s' "$queued" | while IFS= read -r message; do
        record "$(queue_entry remove "$message")" \
          "$(printf '{"type":"attachment","attachment":{"type":"queued_command","prompt":"%s","commandMode":"prompt","origin":{"kind":"human"}}}' "$(json_text "$message")")"
      done
      queued=
      echo "claude-stub took what was queued"
      ;;
    run-tools)
      record \
        "$(tool_use_entry toolu_kb_slow Bash '{"command":"made-up slow check"}')" \
        "$(tool_use_entry toolu_kb_quick Bash '{"command":"made-up quick check"}')" \
        "$(tool_result_entry toolu_kb_quick '"made-up quick output"')"
      running_tool=1
      echo "claude-stub running tools"
      ;;
    finish)
      open_turn=
      [ -n "$running_tool" ] &&
        record "$(tool_result_entry toolu_kb_slow '"made-up slow output"')"
      running_tool=
      turn_stop
      printf '%s' "$queued" | while IFS= read -r message; do
        record "$(queue_entry dequeue "$message")" \
          "$(tagged_entry "$(json_text "$message")" '"promptSource":"queued","origin":{"kind":"human"},')"
      done
      queued=
      echo "claude-stub finished"
      ;;
    "exit "*) exit "${line#exit }" ;;
    bell) printf '\a' ;;
    clear)
      id=$(uuidgen | tr 'A-Z' 'a-z')
      session_start clear
      echo "claude-stub conversation: $id"
      ;;
    think)
      prompt_submit "$line"
      record "$(user_entry "$line")"
      tool_event PreToolUse Bash
      open_turn=1
      echo "claude-stub thinking"
      ;;
    ask-permission)
      asking=1
      tool=Bash
      tool_event PermissionRequest "$tool"
      echo "claude-stub asking permission"
      ;;
    ask-question)
      asking=1
      tool=AskUserQuestion
      tool_event PreToolUse "$tool"
      echo "claude-stub asking a question"
      ;;
    decline)
      asking=
      open_turn=
      record "$(tagged_entry '[Request interrupted by user for tool use]' '')"
      echo "claude-stub declined"
      ;;
    answer)
      asking=
      printf '\033[?25h'
      tool_event PostToolUse "${tool:-Bash}"
      echo "claude-stub answered"
      ;;
    subagent-ask-permission)
      tool_event PermissionRequest Bash agent-stub
      echo "claude-stub subagent asking permission"
      ;;
    subagent-stop)
      tool_event PreToolUse Bash agent-stub
      tool_event PostToolUse Bash agent-stub
      run_hooks SubagentStop \
        "$(printf '{"session_id":"%s","hook_event_name":"SubagentStop","stop_hook_active":false,"agent_id":"agent-stub","agent_type":"general-purpose"}' "$id")"
      echo "claude-stub subagent finished"
      ;;
    "statusline "*)
      command=$(printf '%s' "$settings" | plutil -extract statusLine.command raw -o - - 2>/dev/null)
      output=
      [ -n "$command" ] && output=$(printf '%s' "${line#statusline }" | sh -c "$command")
      echo "claude-stub statusline: $output"
      ;;
    "transcript "*)
      section=${line#transcript }
      "write_section_$section"
      echo "claude-stub wrote transcript $section"
      ;;
    shrink-transcript)
      : >"$saved/$id.jsonl"
      echo "claude-stub shrank transcript"
      ;;
    "print "*)
      end=$(($(date +%s) + ${line#print }))
      while [ "$(date +%s)" -lt "$end" ]; do
        echo "claude-stub printing"
        sleep 0.25
      done
      echo "claude-stub printed"
      ;;
    "!"*)
      record \
        "$(tagged_entry "<bash-input>$(json_text "${line#!}")</bash-input>" '')" \
        "$(tagged_entry '<bash-stdout>made-up shell output</bash-stdout><bash-stderr></bash-stderr>' '')"
      echo "claude-stub ran: ${line#!}"
      ;;
    *)
      if [ -n "$box" ] && [ -n "$open_turn" ]; then
        prompt_submit "$line"
        record "$(queue_entry enqueue "$line")"
        queued="$queued$line
"
        continue
      fi
      prompt_submit "$line"
      record "$(user_entry "$line")" "$(assistant_entry "Made-up reply to: $line")"
      echo "claude-stub heard: $line"
      turn_stop
      ;;
  esac
done
exit 0
