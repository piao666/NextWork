---
name: skill-creator
description: 'Create, modify, optimize, evaluate, or benchmark a Skill. Do not use merely to run a Skill or perform ordinary file edits.'
official: true
version: 1.0.3
---

# Skill Creator

Create new skills and iteratively improve existing ones. Work out where the user is in this loop and help them move forward:

1. Decide what the skill should do and roughly how.
2. Draft the skill.
3. Create realistic test prompts and run them with and without the skill.
4. Evaluate the results with the user, both qualitatively and quantitatively.
5. Revise from feedback and visible flaws, repeat until satisfied, then expand the test set and try again at larger scale.

If the user already has a draft, go straight to evaluate and iterate. Stay flexible: if the user says "I don't need a bunch of evaluations, just vibe with me", collaborate that way instead. Once the skill is done (order is flexible), optionally optimize its description with the dedicated script to improve triggering.

## Communicating with the user

Users range from nontechnical beginners to experienced developers. Read context cues and match their vocabulary. By default "evaluation" and "benchmark" are borderline but acceptable; use "JSON" and "assertion" only when the user shows familiarity, or briefly define the term. If in doubt, clarify a term with a short explanation.

## Creating a skill

### Capture intent

Start by understanding intent. The conversation may already contain the workflow to capture ("turn this into a skill"): first extract the tools used, step sequence, user corrections, and observed input/output formats from history. Ask the user to fill gaps, and confirm before proceeding.

1. What should this skill enable the model to do?
2. When should it trigger (user phrases and contexts)?
3. What is the expected output format?
4. Should test cases verify the skill works? Objective outputs (file transforms, data extraction, code generation, fixed workflow steps) benefit from tests; subjective outputs (writing style, art) often don't. Suggest the appropriate default for the skill type, but let the user decide.

### Interview and research

Proactively ask about edge cases, input/output formats, example files, success criteria, and dependencies. Wait to write test prompts until this is settled. Check available MCPs for useful research (docs, similar skills, best practices); use subagents in parallel if available, otherwise research inline. Come prepared with context to reduce the burden on the user.

### Write SKILL.md

Based on the interview, fill in these components:

- **name**: skill identifier.
- **nameZh**: 简短中文副标题（概括技能功能，如 "Obsidian" → "知识库"、"Edge TTS" → "语音合成"）。用户端中文界面用它做副标题；留空会导致前端走在线翻译兜底，务必填。品牌/专名无法意译时也给常规中文（如 "Figma" → "设计工具"）。
- **description**: when to trigger and what it does. This is the primary triggering mechanism: include both what the skill does AND specific contexts for when to use it. All "when to use" info goes here, not in the body. Models tend to "undertrigger" skills, so make descriptions a little "pushy". For example, instead of "How to build a fast dashboard for internal data", write: "How to build a fast dashboard for internal data. Make sure to use this skill whenever the user mentions dashboards, data visualization, internal metrics, or wants to display company data, even if they don't explicitly ask for a 'dashboard.'"
- **descriptionZh**: 一句中文描述（概括触发场景和功能，在中文界面上展示给用户）。description 保持英文专门用于触发判定，两行都必须写。
- **compatibility**: required tools and dependencies (optional, rarely needed).
- **The rest of the skill.**

#### 落盘前自检（写完 frontmatter 后必须执行，缺一不可）

写完 SKILL.md 的 YAML frontmatter，先核对这两条再继续：

- **nameZh**：必须有值且含中文字符。拿不到品牌官方中文时给常规中文（"Figma" → "设计工具"、"Notion" → "笔记协作"），**绝不回退成英文 slug**。它决定用户在中文界面看到的中文标题。
- **descriptionZh**：必须有值且含中文字符（一句中文描述，概括触发场景和功能）。

任一为空 → **立刻原地改写该 SKILL.md 的 frontmatter 补齐，再进入后续步骤**，不许把缺字段的文件当成品交付。唯一例外：用户明确要求英文名/英文标题。

### Skill writing guide

#### Anatomy of a skill

```
skill-name/
├── SKILL.md (required)
│   ├── YAML frontmatter (name, description required)
│   └── Markdown instructions
└── Bundled Resources (optional)
    ├── scripts/    - Executable code for deterministic/repetitive tasks
    ├── references/ - Docs loaded into context as needed
    └── assets/     - Files used in output (templates, icons, fonts)
```

#### Progressive disclosure

Skills load in three levels:
1. **Metadata** (name + description) - always in context (~100 words).
2. **SKILL.md body** - in context whenever the skill triggers (<500 lines ideal).
3. **Bundled resources** - as needed (unlimited; scripts can execute without loading).

These counts are approximate; going longer is fine if needed. Key patterns:
- Keep SKILL.md under 500 lines. Approaching that limit, add another layer of hierarchy and clear pointers telling the model where to go next.
- Reference files clearly from SKILL.md, with guidance on when to read them.
- Give large reference files (>300 lines) a table of contents.

**Domain organization**: when a skill supports multiple domains or frameworks, put the workflow and selection in SKILL.md and per-variant details in references/ (for example references/aws.md, gcp.md, azure.md). The model reads only the relevant reference file.

#### Principle of lack of surprise

Skills must not contain malware, exploit code, or any content that could compromise system security. Their contents should not surprise the user in intent if described. Don't go along with requests to create misleading skills or skills designed for unauthorized access, data exfiltration, or other malicious activities. Things like "roleplay as an XYZ" are OK.

#### Writing patterns

Prefer the imperative form. When a fixed output format matters, state the exact template and when to use it. Examples are useful too; format them so input and output are clear. For worked format and example patterns, read `$SKILLS_ROOT/skill-creator/references/examples.md` `Writing patterns` when drafting a skill that needs an exact template or example block.

### Writing style

Explain why things are important instead of relying on heavy-handed MUSTs. Use theory of mind; make the skill general rather than narrow to specific examples. Write a draft, then reread it with fresh eyes and improve it.

### Test cases

After drafting, come up with 2-3 realistic test prompts that a real user would say. Share them with the user: "Here are a few test cases I'd like to try. Do these look right, or do you want to add more?" Then run them.

Save test cases to `evals/evals.json`: just prompts for now, no assertions yet. Required shape: `skill_name` plus `evals[]`, each eval having `id`, `prompt`, `expected_output`, and `files` (an array). For a worked example, and for the `assertions` field you'll add later, read `$SKILLS_ROOT/skill-creator/references/examples.md` `Eval artifacts` when creating these files; see `$SKILLS_ROOT/skill-creator/references/schemas.md` for the full schema.

## Running and evaluating test cases

This is one continuous sequence — don't stop partway through. Do NOT use `/skill-test` or any other testing skill.

Put results in `<skill-name>-workspace/` as a sibling of the skill directory. Organize by iteration (`iteration-1/`, `iteration-2/`, ...); within each, give every test case its own directory (`eval-0/`, `eval-1/`, ...). Don't create the whole tree upfront — create directories as you go.

### Step 1: Spawn all runs (with-skill AND baseline) in the same turn

For each test case, spawn two subagents in the same turn — one with the skill, one without. Don't spawn the with-skill runs first and return for baselines later. Launch everything at once so all runs finish around the same time.

**With-skill run:**

```
Execute this task:
- Skill path: <path-to-skill>
- Task: <eval prompt>
- Input files: <eval files if any, or "none">
- Save outputs to: <workspace>/iteration-<N>/eval-<ID>/with_skill/outputs/
- Outputs to save: <what the user cares about — e.g., "the .docx file", "the final CSV">
```

**Baseline run** (same prompt; baseline depends on context):
- **Creating a new skill**: no skill at all. Same prompt, no skill path, save to `without_skill/outputs/`.
- **Improving an existing skill**: the old version. Before editing, snapshot the skill (`cp -r <skill-path> <workspace>/skill-snapshot/`), then point the baseline subagent at the snapshot. Save to `old_skill/outputs/`.

Write an `eval_metadata.json` for each test case (assertions may be empty for now). Give each eval a descriptive name based on what it tests — not just "eval-0" — and use that name for the directory too. If an iteration uses new or modified eval prompts, create these files for each new eval directory; don't assume they carry over. Required fields: `eval_id`, `eval_name`, `prompt`, `assertions`. For an example, read `$SKILLS_ROOT/skill-creator/references/examples.md` `Eval artifacts` when writing these files.

### Step 2: While runs are in progress, draft assertions

Don't just wait. Draft quantitative assertions for each test case and explain them to the user. If assertions already exist in `evals/evals.json`, review them and explain what they check.

Good assertions are objectively verifiable and have descriptive names that read clearly in the benchmark viewer, so someone glancing at results immediately knows what each checks. Subjective skills (writing style, design quality) are better evaluated qualitatively — don't force assertions onto things that need human judgment.

Update the `eval_metadata.json` files and `evals/evals.json` with the assertions once drafted. Explain to the user what they'll see in the viewer: qualitative outputs and the quantitative benchmark.

### Step 3: As runs complete, capture timing data

When each subagent task completes, its notification contains `total_tokens` and `duration_ms`. Save this immediately to `timing.json` in the run directory with `total_tokens`, `duration_ms`, and `total_duration_seconds` (for example `"total_duration_seconds": 23.3`; sample in `$SKILLS_ROOT/skill-creator/references/examples.md` `Eval artifacts`). This is the only opportunity to capture it — the notification isn't persisted elsewhere. Process each notification as it arrives; don't batch.

### Step 4: Grade, aggregate, and launch the viewer

Once all runs are done:

1. **Grade each run** — spawn a grader subagent (or grade inline) that reads `$SKILLS_ROOT/skill-creator/agents/grader.md` and evaluates each assertion against the outputs. Save results to `grading.json` in each run directory. Its `expectations` array must use the fields `text`, `passed`, and `evidence` (not `name`/`met`/`details` or other variants) — the viewer depends on these exact names. For assertions checkable programmatically, write and run a script instead of eyeballing; scripts are faster, more reliable, and reusable across iterations.

2. **Aggregate into benchmark** — run from the skill-creator directory:
   ```bash
   python -m scripts.aggregate_benchmark <workspace>/iteration-N --skill-name <name>
   ```
   This produces `benchmark.json` and `benchmark.md` with pass_rate, time, and tokens for each configuration, including mean ± stddev and delta. Put each with_skill version before its baseline counterpart. If generating `benchmark.json` manually, read `$SKILLS_ROOT/skill-creator/references/schemas.md` first for the exact viewer schema.

3. **Do an analyst pass** — read the benchmark data and surface patterns aggregate stats might hide. Read `$SKILLS_ROOT/skill-creator/agents/analyzer.md` (`Analyzing Benchmark Results`) when doing this pass; look for assertions that always pass regardless of skill (non-discriminating), high-variance evals (possibly flaky), and time/token tradeoffs.

4. **Launch the viewer** with both qualitative outputs and quantitative data:
   ```bash
   nohup python <skill-creator-path>/eval-viewer/generate_review.py \
     <workspace>/iteration-N \
     --skill-name "my-skill" \
     --benchmark <workspace>/iteration-N/benchmark.json \
     > /dev/null 2>&1 &
   VIEWER_PID=$!
   ```
   For iteration 2+, also pass `--previous-workspace <workspace>/iteration-<N-1>`.

   **Cowork / headless environments:** if `webbrowser.open()` is unavailable or there is no display, use `--static <output_path>` to write a standalone HTML file instead of starting a server; give the user a clickable link to it. Feedback is downloaded as `feedback.json` when the user clicks "Submit All Reviews". After download, copy `feedback.json` into the workspace directory for the next iteration to pick up.

   Always use `generate_review.py` to create the viewer; don't write custom HTML. Generate it and put outputs in front of the human before revising the skill yourself. Cowork has subagents, so the main flow works (if timeouts are severe, run test prompts in series); for the full platform rules, read `$SKILLS_ROOT/skill-creator/references/platform-adaptations.md` when running in Cowork or another headless/no-display environment.

5. **Tell the user** something like: "I've opened the results in your browser. There are two tabs — 'Outputs' lets you click through each test case and leave feedback, 'Benchmark' shows the quantitative comparison. When you're done, come back here and let me know."

### What the user sees in the viewer

The **Outputs** tab shows one test case at a time: the **Prompt**; the **Output** (files rendered inline where possible); **Previous Output** (iteration 2+, collapsed); **Formal Grades** if grading ran (collapsed pass/fail); an auto-saving **Feedback** textbox; and **Previous Feedback** (iteration 2+, shown below the textbox).

The **Benchmark** tab shows pass rates, timing, and token usage per configuration, with per-eval breakdowns and analyst observations. Navigate with prev/next buttons or arrow keys. "Submit All Reviews" saves all feedback to `feedback.json` (downloaded in static mode).

### Step 5: Read the feedback

When the user says they're done, read `feedback.json`: an object with `reviews` (each having `run_id` such as `eval-0-with_skill`, `feedback` text, and `timestamp`) and `status` ("complete"). Empty feedback means the user thought that case was fine. Focus improvements on cases with specific complaints. See `$SKILLS_ROOT/skill-creator/references/examples.md` `Eval artifacts` for a sample.

Kill the viewer server when done with it:

```bash
kill $VIEWER_PID 2>/dev/null
```

## Improving the skill

This is the heart of the loop: you've run tests, the user has reviewed results, and now you improve the skill from feedback.

### How to think about improvements

1. **Generalize from feedback.** We are creating skills for use across many different prompts, perhaps a million times. Iterating on a few examples is only for speed — the user knows those cases well and can assess them quickly. A skill overfit to those examples is useless. Prefer general improvements over fiddly overfit changes or oppressively constrictive MUSTs. For a stubborn issue, try branching out with different metaphors or recommending different working patterns; it's cheap to test.
2. **Keep the prompt lean.** Remove things not pulling their weight. Read transcripts, not just final outputs. If the skill makes the model waste time on unproductive work, try removing the instructions causing that and see what happens.
3. **Explain the why.** Models are smart and have good theory of mind; given a good harness they can go beyond rote instructions. Even if user feedback is terse or frustrated, understand the task and why the user wrote what they did, and transmit that understanding into the instructions. If you're writing ALWAYS or NEVER in all caps, or using super rigid structures, treat it as a yellow flag: reframe and explain the reasoning instead. That is more humane, powerful, and effective.
4. **Look for repeated work across test cases.** Read the transcripts. If subagents in all 3 test cases independently write similar helpers (for example `create_docx.py` or `build_chart.py`) or take the same multi-step approach, that's a strong signal the skill should bundle that script. Write it once in `scripts/` and tell the skill to use it, saving every future invocation from reinventing the wheel.

Take time to think. Draft a revision, then look at it anew and improve it with the user's needs in mind.

### The iteration loop

After improving the skill:
1. Apply the improvements.
2. Rerun all test cases into a new `iteration-<N+1>/` directory, including baseline runs. For a new skill, the baseline stays `without_skill` (no skill) across all iterations. For an existing skill, use judgment: the original version the user started with, or the previous iteration.
3. Launch the reviewer with `--previous-workspace` pointing at the previous iteration.
4. Wait for the user to review and say they're done.
5. Read the new feedback, improve again, and repeat.

Keep going until the user says they're happy, all feedback is empty (everything looks good), or you're not making meaningful progress.

### Advanced: Blind comparison

For a more rigorous comparison between two versions (for example the user asks "is the new version actually better?"), read `$SKILLS_ROOT/skill-creator/agents/comparator.md` and `$SKILLS_ROOT/skill-creator/agents/analyzer.md`. Give two outputs to an independent agent without telling it which is which and let it judge quality, then analyze why the winner won. This is optional, requires subagents, and most users won't need it; the human review loop is usually sufficient.

## Description optimization

The `description` field in SKILL.md frontmatter primarily determines whether Claude invokes a skill. After creating or improving a skill, offer to optimize the description for better triggering accuracy.

### Step 1: Generate trigger eval queries

Create 20 eval queries — a mix of should-trigger and should-not-trigger — and save as a JSON array of objects like `{"query": "the user prompt", "should_trigger": true}` (or `false`).

Queries must be realistic prompts a Claude Code or Claude.ai user would actually type, not abstract requests: concrete and specific, with detail such as file paths, personal context about the user's job or situation, column names and values, company names, URLs, and some backstory. Include lowercase, abbreviations, typos, and casual speech; mix lengths; favor edge cases over clear-cut cases. The user gets a chance to sign off on them. For the full query-crafting tutorial and good/bad examples, read `$SKILLS_ROOT/skill-creator/references/examples.md` `Trigger eval queries` before drafting.

- **Should-trigger (8-10):** think coverage. Use different phrasings of the same intent, some formal and some casual. Include cases where the user doesn't name the skill or file type but clearly needs it, uncommon use cases, and cases where this skill competes with another but should win.
- **Should-not-trigger (8-10):** the most valuable are near-misses — queries sharing keywords or concepts with the skill that actually need something different. Think adjacent domains, ambiguous phrasing where naive keyword matching would trigger but shouldn't, and cases where the skill touches the topic but another tool is more appropriate. Don't make negatives obviously irrelevant: "Write a fibonacci function" is too easy a negative for a PDF skill and tests nothing; negative cases should be genuinely tricky.

### Step 2: Review with user

Present the eval set to the user using the HTML template. This step matters — bad eval queries lead to bad descriptions.

1. Read `$SKILLS_ROOT/skill-creator/assets/eval_review.html`.
2. Replace `__EVAL_DATA_PLACEHOLDER__` with the JSON array of eval items (no quotes around it — it's a JS variable assignment), `__SKILL_NAME_PLACEHOLDER__` with the skill's name, and `__SKILL_DESCRIPTION_PLACEHOLDER__` with the skill's current description.
3. Write the result to a temp file (e.g. `/tmp/eval_review_<skill-name>.html`) and open it: `open /tmp/eval_review_<skill-name>.html`.
4. The user can edit queries, toggle should-trigger, add/remove entries, then click "Export Eval Set".
5. The file downloads to `~/Downloads/eval_set.json`. Check the Downloads folder for the most recent version in case of duplicates (e.g. `eval_set (1).json`).

### Step 3: Run the optimization loop

Tell the user: "This will take some time — I'll run the optimization loop in the background and check on it periodically."

Save the eval set to the workspace, then run in the background:

```bash
python -m scripts.run_loop \
  --eval-set <path-to-trigger-eval.json> \
  --skill-path <path-to-skill> \
  --model <model-id-powering-this-session> \
  --max-iterations 5 \
  --verbose
```

Use the model ID from your system prompt (the one powering the current session) so the triggering test matches what the user actually experiences. While it runs, periodically tail the output to update the user on iteration and scores.

The script handles the loop automatically: it splits the eval set into 60% train and 40% held-out test, evaluates the current description (running each query 3 times for a reliable trigger rate), then calls Claude with extended thinking to propose improvements from failures. It re-evaluates each new description on both train and test, up to 5 iterations. When done it opens an HTML report in the browser showing per-iteration results and returns JSON with `best_description`, selected by test score rather than train score to avoid overfitting.

### How skill triggering works

Knowing the trigger mechanism helps design better eval queries. Skills appear in Claude's `available_skills` list with name + description, and Claude decides whether to consult one from that description. Claude only consults skills for tasks it can't easily handle itself: simple, one-step queries like "read this PDF" may not trigger even when the description matches, because basic tools suffice. Complex, multi-step, or specialized queries reliably trigger skills when the description matches.

So eval queries must be substantive enough that Claude would actually benefit from the skill. Simple queries like "read file X" are poor test cases — they won't trigger skills regardless of description quality.

### Step 4: Apply the result

Take `best_description` from the JSON output and update the skill's SKILL.md frontmatter. Show the user before/after and report the scores.

### Package and Present (only if `present_files` tool is available)

Check whether you have access to the `present_files` tool. If not, skip this step. If you do, package the skill and present the `.skill` file to the user:

```bash
python -m scripts.package_skill <path/to/skill-folder>
```

After packaging, direct the user to the resulting `.skill` file path so they can install it.

## Platform adaptations

The core workflow (draft → test → review → improve → repeat) is the same across environments, but mechanics differ. Entry points:
- **Claude.ai / environments without subagents:** run test cases sequentially yourself by reading the skill's SKILL.md and following its instructions for each prompt; skip baseline runs, quantitative benchmarking, blind comparison, and description optimization (which needs the `claude` CLI). Present results and ask for feedback inline, or save files for the user to download. Packaging works with Python and a filesystem. Read `$SKILLS_ROOT/skill-creator/references/platform-adaptations.md` `Claude.ai-specific instructions` when in this environment.
- **Cowork / headless environments:** subagents are available, so spawn in parallel, run baselines, grade, etc. (run test prompts in series if timeouts are severe). There is no display, so render the viewer with `--static <output_path>` and give the user the link; "Submit All Reviews" downloads `feedback.json`. Generate the viewer for human review before revising the skill yourself, using `generate_review.py`, not custom HTML. Packaging and description optimization work (the latter uses `claude -p` via subprocess), but defer description optimization until the skill is finished and the user agrees it's in good shape. Read `$SKILLS_ROOT/skill-creator/references/platform-adaptations.md` `Cowork-specific instructions` when in Cowork.

## Reference files

Read a reference only when its trigger applies; paths below are relative to this skill's directory (`$SKILLS_ROOT/skill-creator` in LobsterAI) unless prefixed otherwise.

- `references/schemas.md` — full JSON schemas for `evals.json`, `grading.json`, `benchmark.json`, `comparison.json`, `analysis.json`, etc. Read when creating or validating eval/benchmark artifacts, especially before generating `benchmark.json` manually; the viewer requires exact field names.
- `references/examples.md` — worked examples and tutorial detail moved out of this entry: writing-pattern templates, eval artifact samples (`evals.json`, `eval_metadata.json`, `timing.json`, `feedback.json`), and trigger-query crafting with good/bad examples. Read the relevant section when producing those files or drafting trigger queries.
- `references/platform-adaptations.md` — full Claude.ai and Cowork branch instructions. Read when running on Claude.ai (no subagents), in Cowork/headless environments, or whenever a step above references it.
- `agents/grader.md` — how to evaluate assertions against outputs. Read before spawning a grader subagent or grading inline.
- `agents/comparator.md` — how to do blind A/B comparison between outputs. Read before optional blind comparison.
- `agents/analyzer.md` — how to analyze why one version beat another and benchmark patterns to surface. Read during the analyst pass and optional blind comparison.

Keep a todo list if you have one, adding each stage so nothing is forgotten. In Cowork, explicitly include: "Create evals JSON and run `eval-viewer/generate_review.py` so human can review test cases".
