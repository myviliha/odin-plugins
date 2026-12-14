---
description: How this project's documents connect: who made, read, asked about and shared them, and save what you read
argument-hint: [person or a page to save]
---

Show me this project's knowledge graph. Call odin_knowledge_graph with this project (and `person` if $ARGUMENTS names one). Tell me:

1. **What happened, in order** (`activity`): who read, asked about, edited or shared which document, and when, in plain lines like "Eric shared the website page in Slack #team at 13:10". Newest first, at most ten.
2. **The documents** (`nodes` of type document): the number, the title, the source, who last edited it and when, and its short description. Where `edges` link two documents (copy, disagrees, same_topic), say so.
3. **Who sees this**: say what `sharing.note` says in a line. I see my own reading and questions; colleagues' reading shows only when the project turned it on.

If $ARGUMENTS is a page, document or message I read or shared that ODIN cannot see by itself (a web page, a message in Slack), save it with odin_save_context: kind `saved_context` (what I read and the question I asked, with `question` and a short `note` of the context) or `shared` (with `channel`, for example "Slack #team"). Keep it private unless I say to show it to the project, and ask me before choosing `visibility: project`. Never save a credential or a secret in a note.

To show or hide colleagues' reading for the whole project, ask me first, then use odin_set_activity_sharing. It needs the project's manager or a company administrator.

Be plain about the limits: ODIN knows what it syncs and what agents report. It does not watch a browser or read Slack by itself, and a source that shows only an id for the editor shows nothing.
