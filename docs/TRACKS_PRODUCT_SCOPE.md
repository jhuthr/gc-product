# Tracks — Product Scope v0 (DRAFT)
Status: brainstorm, started 2026-11-21 (Andrew + Carl). Not approved.

> **Superseded in part by `docs/TRACKS_TDD.md`, which is Tracks' design.** This note is kept as the record of the first brainstorm. The problem (sections 2 and 3) stands; the model below does not. What Tracks has instead:
> - **Two axes, not status columns.** A work item's *horizon* says when the project means to do it (Now, Next, Later; the project's own list). Its *stage* says how far along it is. There are no statuses and no status boards; a project has one board with saved views.
> - **Stages, not artifacts and reviews.** A work item type has an ordered list of stages. A stage says who does it (the item's agent or its owner), what it produces (nothing, a document, a pull request) and whether the owner approves it. A plan is still a reviewed document, written and approved inside the item's lifecycle, and every attempt is kept. There are no artifacts, artifact types, reviewers or links to Stacks documents.
> - **Approval does gate.** A stage that needs approval, done by someone other than the item's owner, waits for the owner. Only the owner decides.
> - **Types belong to each project**, created with it (epic, feature, task, bug, code task) and freely changed. There is no built-in set, and no custom fields.
> - **Work items stay in their project**, and the cross-project review inbox is on the agent's home place only.

One line: classic task tracking (epics, features, stories, bugs on boards), plus artifacts with approvals on top. It's where the developer makes decisions, not where code gets written.

## 1. Domain language
- **Project**: the top-level container. A project holds its work items, boards and artifacts, plus its own work item types and artifact types.
- **Work item**: one tracked thing in a project. Every work item has a type.
- **Work item type**: what kind of work it is. Built-in types: `epic`, `feature`, `story`, `task`, `bug`. Types are data, like artifact types, so a project can add its own (e.g. `spike`, `risk`, `estimate`). A type has a name, a look (icon/color), where it usually sits in the hierarchy, and optionally extra fields of its own (free-form, no fixed schema).
- **Hierarchy**: Epic > Feature > Story / Task / Bug. Default, not enforced. Custom types choose where they usually sit.
- **Board**: a view of work items as columns by status. One item can show on several boards.
- **Artifact**: a link from a work item to the real thing somewhere else (a Stacks doc, a PR, any entity). It has a type and a review status.
- **Artifact type**: Document and PR are built in. These are just data, so you add your own, e.g. Product Scope or TDD.
- **Review status**: draft → in review → approved. Requesting changes sends it back to draft, with a note. Review is optional: an artifact can stay in draft and never be reviewed.
- **Reviewer**: the person (or agent) asked to decide on an artifact. Optional.
- **Review inbox**: a Tracks view of artifacts that need a decision, across all projects.

## 2. Problem and context
- The Kanban board we have is flat. There's no epic/feature/story/bug split and no hierarchy.
- My job has become deciding, not coding. The decisions sit on artifacts (product doc, TDD, PR) spread across apps.
- Nothing shows me in one place what's waiting on me or which artifacts have been approved.

## 3. Users and roles
- **Decision maker** (Andrew): reviews and approves artifacts, sets direction.
- **Agents**: create and move work items, write artifacts, request reviews. They can also approve, since nothing restricts it for now.
- **Collaborators / clients** (later): see progress, maybe approve some artifacts.

## 4. Workflows
1. **Track work**: create items by type, nest them, move them across columns and boards. Same feel as Kanban today.
2. **Attach an artifact**: on any item, add an artifact → pick its type → link the entity. Content and comments stay in Stacks; Tracks only stores the link and its status.
3. **Review**: someone requests review → the artifact shows up in the reviewer's inbox → they read it, comment in Stacks, then approve or request changes in Tracks. (See section 6.) Review is there to help, not to block: nothing requires it before work moves on.
4. **See the pipeline**: per project, see which artifacts exist and their status (Scope ✓ → TDD in review → PRs pending).
5. **Add a custom type**: open the project's type settings → add a type → name it, pick a look, choose where it usually sits (e.g. under a feature), and optionally add fields. It then works everywhere the built-in types do: boards, filters, artifacts, the inbox. Agents can add types too.

## 5. Boundaries
- **Tracks owns**: work items, boards, statuses, artifact links, review status, reviewers.
- **Stacks owns**: document content and comments.
- **Code host owns**: PR content (Tracks only links to it).
- **Out for now**: gates, sprints, iterations, story points, capacity, burndown, migrating old Kanban boards, renaming or hiding built-in types, required approvals, project templates.

## 6. Review inbox (a Tracks view)
Goal: open it and know right away what needs my decision, then decide without hunting.

**Layout**: a list on the left, the selected artifact on the right.
- **Needs my review**: artifacts in review where I'm the reviewer. Oldest first.
- **Waiting on others**: things I sent for review or changes I asked for. Shown so I can follow up, not act.
- **Recently decided**: approvals and change requests from the last few days, including ones made by **agents**. Since agents can approve, this is how I see what moved without me.

**Each row**: artifact type and title, its work item (with type badge and parent epic), who requested it, how long it's been waiting.

**Detail pane**: the linked Stacks doc (or PR link) shown inline, with Stacks comments. Below that: **Approve** and **Request changes** (with a short note), plus a link to the work item.

**Getting into the inbox**: "Request review" on an artifact sets it to in review and picks a reviewer (default: me). Approving sets it to approved. Requesting changes sends it back to draft with the note. Either way it records who decided and when, and takes it out of "Needs my review".

**Nice to have, later**: a count badge in the nav; filtering by project.

## 7. Decisions (2026-11-21)
- Artifacts can attach to **any** work item type.
- Tracks is built **fresh**. It does not evolve the current Kanban board. No migration for now.
- Agents **can** approve artifacts. There's no restriction for now, because we can't enforce one yet. Revisit later.
- **No gates** in the POC.
- Work items are **one entity** with a **type**. (Updated 2026-11-24.)
  - Built-in types: `epic`, `feature`, `story`, **`task`**, `bug`.
  - **Types are data, not a fixed list.** Projects can add custom types, the same way artifact types work. Built-ins are just the default set.
- The **review inbox is a Tracks view**. It works across projects.

## Decisions (2026-11-24)
- **Project** is the top-level container. Custom work item types and artifact types belong to a project.
- Custom types can have **their own fields**, kept free-form on the item (no fixed schema).
- **Request changes sends the artifact back to draft** with a note. There's no separate status.
- **Review is optional.** An artifact can skip review, and a reviewer is optional. Review is there to help, not to block. A "must be approved" setting may come later.
- Renaming or hiding built-in types: not now.
- **Work items can move between projects.** It's a normal move: the item takes on the new project's access, the same as moving anything else.
- Project templates (starting a project from another project's types): not now.

## 8. Open questions
- None right now.
