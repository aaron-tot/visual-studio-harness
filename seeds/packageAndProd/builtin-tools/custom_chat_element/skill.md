# Custom chat elements

A **custom chat element** is an HTML page you author once and then *render* in a
chat message with a JSON payload. The rendered page appears inline in the
message, sandboxed, at the exact position of the tool call — like a richer
` ```html ` block, but the markup is stored and reused.

Use the `custom_chat_element` tool with an `action`:
`render`, `save`, `read`, `list`, `delete`.

## When to use one (and when not)

**Use plain markdown** for anything markdown handles fine: prose, lists, simple
tables, short code. Do not build an element for something a heading and a table
can do — it costs more tokens to author and more for the user to read.

**Reach for a custom chat element when** the output needs visual structure that
markdown cannot express, or when the *same* presentation is needed repeatedly:

- recurring reports (status, metrics, findings tables, columns, badges, charts)
- org charts, timelines, dependency trees
- comparison matrices, scoring tables
- layout / web-page mockups and design examples
- dashboards or one-off interactive widgets the user can click around in

Both **one-off** and **ongoing** use cases are valid: a throwaway mockup can
live in `session` scope, a report template that will be reused belongs in
`project`.

## Scopes — where the element is stored

| Scope | Location | Use for |
|---|---|---|
| `project` **(default)** | `<workspace>/.agentHarness/custom-chat-elements/<name>/` | The normal home. Anything specific to this project. |
| `session` | `<dataDir>/session/<sessionId>/custom-chat-elements/<name>/` | Throwaway elements that should disappear with the session. |
| `global` | `<dataDir>/custom-chat-elements/<name>/` | Only when the element is genuinely project-agnostic. |

- `save` **defaults to `project`** — that is what you want almost always.
- Omitting `scope` on `render` / `read` / `delete` resolves **session → project → global**;
  the result tells you which scope was used.
- Don't use `session` for anything the user may want later — session data is deleted
  with the session.

## The element contract

`save` takes `name`, `title`, `description`, `html`, and optionally `dataSchema`
+ `sampleData`.

Inside `html`, your own inline JavaScript reads the payload from:

```js
window.__DATA__          // the JSON payload passed to render
window.__ELEMENT__       // { name, scope, version }
```

The page runs in a sandbox: scripts and inline styles work, but there is **no
network access**, no `localStorage`, and no access to the app. `fetch` will
fail — do not try to load external scripts, fonts or images.

A minimal element:

```html
<h2 id="title"></h2>
<table><tbody id="rows"></tbody></table>
<script>
  const d = window.__DATA__;
  document.getElementById('title').textContent = d.title;
  document.getElementById('rows').innerHTML = d.rows
    .map(r => `<tr><td>${r.label}</td><td>${r.value}</td></tr>`)
    .join('');
</script>
```

The payload can be **any JSON value** — an object with several keys, an array, or
a scalar. Elements that need several data sets should take one object
(e.g. `{ summary: {...}, rows: [...], meta: {...} }`).

`dataSchema` (optional) is a JSON Schema describing that payload
(`type`, `required`, `properties`, `items`, `enum`, `additionalProperties`).
When present, `render` validates the payload and returns the failing paths so
you can fix it — write one whenever the element has a non-obvious shape.

## Rendering — and saving tokens

```jsonc
// 1. inline payload
{ "action": "render", "name": "daily-report",
  "data": { "title": "Today", "rows": [ { "label": "Build", "value": "green" } ] } }

// 2. from a file — costs no tokens
{ "action": "render", "name": "daily-report", "dataFile": ".reports/2026-12-16.json" }
```

`data` and `dataFile` are mutually exclusive; pass exactly one.

**Token tip:** if the payload already exists on disk — or can be produced by a
script — write the JSON file once (with `write` or a script) and render with
`dataFile`. Never re-send a large dataset inline when a file already holds it.
The `dataFile` path must be inside the workspace (or the external-directory
permission must allow it) and must be valid JSON.

## Output of `render`

One short line, e.g.

```
Rendered custom chat element "daily-report" (scope: project, v3, 412 bytes of data from inline).
```

No HTML and no payload echo is returned — repeating them would waste context.
The user sees the rendered page inline in the message, with a **Data** toggle
and an **Open ↗** button for a standalone tab.

## Versioning

Every `save` on an existing element bumps `version` and keeps the previous HTML
in the element's history. If you change `dataSchema`, the version bump tells the
user the element changed — re-render when the shape changes.

## Typical flow

1. `list` — check whether a suitable element already exists.
2. `read` — inspect its HTML + `dataSchema` before changing it.
3. `save` — create or update (bump version).
4. `render` — show it to the user with the payload for this message.
