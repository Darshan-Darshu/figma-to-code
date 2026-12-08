# Personal Portfolio: Export and Test Preparation

## Populated Test Packages

Use [portfolio-annotations.json](portfolio-annotations.json) to import populated annotations into figma-to-code. It contains 43 annotation entries, 11 layer bindings, five synthetic API contracts with schemas/examples, four enter queries, seven actions, and two structured validation rules. The whole portfolio frame `216:14` is the canonical screen at `/`.

1. Open Personal Portfolio Template in figma-to-code, with the Cover page imported.
2. Open the annotation inspector's Review panel and choose Import annotations.
3. Select `portfolio-annotations.json`, inspect the preview, and apply the import. This replaces the annotation project, so export existing work first if it has changed since this inspection.
4. Select the contact form, its inputs, Submit, the navigation controls, or section frames to inspect their annotations and bindings. The imported screen is Portfolio at `/`.

[portfolio-interaction-test.json](portfolio-interaction-test.json) uses the attached Customer Care example's `schema_version: "1.1"` and `files` structure. It can be selected in the same import dialog and merged. The current UI Factory importer produces seven root/API annotation entries, three input bindings, and five API operations from it, with no unresolved layers. Its warnings are expected: section structure, API response schemas, and non-navigation interactions are not converted into structured app contracts. Use the native package above for the full layer annotations, submission action, queries, and validation; importing the reference-format bundle afterward can overwrite native records if chosen as the merge winner.

Both packages are hand-authored TEST ONLY fixtures grounded in the cached design's actual node IDs. The five endpoints, validation thresholds, section scrolling, inline response states, and mock values are proposed behavior, not discovered production requirements. The API base URL and media URLs use the reserved `.invalid` domain; configure request interception or a local mock service before runtime tests. No backend server is included or started. These files do not modify the live desktop cache by themselves.

Regenerate and validate against the local cache from the project directory:

```sh
node --experimental-strip-types --import ./test-register.mjs scripts/export-portfolio-test.mjs
```

Use Node 24 or another version supporting the existing test loader. An optional first argument specifies an alternate figma-cache directory. The generator verifies lossless native import, exact Figma-node resolution, and zero project diagnostics before writing either populated package. Real rendering, submission, and network behavior still need runtime verification.

## Verified Local Snapshot

Inspected on 2026-12-04 from the desktop app's saved cache, not a live Figma or backend request.

- Project: Personal Portfolio Template (Community).
- Figma: https://www.figma.com/design/PvryE8ovMPqhc9MIoeL6Ro?node-id=216-14
- File key: `PvryE8ovMPqhc9MIoeL6Ro`.
- Cached design version: `2428288747281631885`.
- Imported page: Cover, node `216:6`; 246 cached nodes.
- Cached structure is complete for the imported data. Other Figma pages and live changes were not verified.
- Annotation schema: 3; saved revision: 4.
- One screen: `screen-83c1pd7s`, name `screen-01`, route `/route-01`.
- Zero annotation entries, bindings, API sources, operations, authentication profiles, business rules, documents, stores, and component contracts.
- Screen form/server/UI state, queries, and actions are empty.

## Current Export

[annotations.json](annotations.json) is the original saved-state snapshot, not the populated fixture. It contains the saved project unchanged, including its current frame assignments and empty API catalog. No existing endpoint, base URL, authentication contract, or request/response schema was available to export from that snapshot.

In the app, the Handoff panel also offers Export annotations, Export handoff, and Export diagnostics. Annotation export includes operations and their schemas when populated. The handoff export additionally compiles a generation specification. This folder does not claim a verified runtime handoff or a working API collection.

## Imported Design Inventory

| Area | Frame node | Observed content |
| --- | --- | --- |
| Whole portfolio | `216:14` | Personal Portfolio Template; contains all sections below |
| Navigation | `216:243` | Home, Case Studies, Testimonials, Recent work, Get In Touch |
| Header | `216:154` | Your Name Here, intro, Let's get started, Worked with |
| Case studies | `216:110` | Fintech, EdTech, Pharma; View case study controls |
| Testimonials | `216:68` | Four client testimonials |
| Recent work | `216:37` | Two work items and Know more controls |
| Contact | `216:16` | Email, Mobile, Message, Submit |
| Social links | `216:256` | Social media icons; destinations not defined in the saved spec |

Contact mapping candidates, based on displayed text rather than generic layer names:

| Meaning | Container node | Text node | Proposed binding |
| --- | --- | --- | --- |
| Email | `216:33` | `216:36` | `form.email` |
| Mobile | `216:25` | `216:28` | `form.mobile` |
| Message | `216:29` | `216:32` | `form.message` |
| Submit | `216:18` | `216:19` | Click action calling contact submission |

The Mobile and Message containers are both named Password in Figma. Their visible labels are Mobile and Message; do not generate password fields from those container names.

## Readiness Findings

1. The default page frame is currently `216:256` (Social media icons), while `216:14` (the whole portfolio) is a custom feature. Before generation testing, make `216:14` the canonical default page and remove the social-icons frame as a separate page feature unless explicitly needed. The export intentionally preserves the original state.
2. The screen name and route are placeholders. Suggested test configuration: Portfolio at `/`; this has not been applied.
3. There are no behavior annotations, field bindings, API calls, validation rules, or response-state definitions. Visual content alone does not establish these contracts.
4. Existing project diagnostics return no issues for this snapshot. That result checks structural consistency, not behavioral completeness or the semantic correctness of the selected default frame.
5. Copy remains template content. Navigation destinations, project-detail destinations, social URLs, responsive behavior, and form requirements need explicit decisions.

## Proposed API Contract for Tests

These are suggestions for a mock backend, NOT discovered or exported production endpoints. No server URL or authentication requirement is known. A static portfolio only needs a contact submission service if its content is bundled locally; the read endpoints below are optional for a data-driven test.

| Proposed operation ID | Method and path | Suggested successful response | Intended use |
| --- | --- | --- | --- |
| `getPortfolio` | `GET /api/portfolio` | `200 { name, intro, avatarUrl, clients: [], socialLinks: [] }` | Header and social content |
| `listCaseStudies` | `GET /api/case-studies` | `200 { items: [{ id, title, category, summary, imageUrl, href }] }` | Case-study cards |
| `listTestimonials` | `GET /api/testimonials` | `200 { items: [{ id, clientName, quote, avatarUrl }] }` | Testimonials |
| `listRecentWork` | `GET /api/works` | `200 { items: [{ id, title, summary, imageUrl, href }] }` | Recent-work cards |
| `submitContact` | `POST /api/contact` | `201 { id, status: "received" }` | Contact form |

Suggested contact request:

```json
{
  "email": "tester@example.com",
  "mobile": "+15555550123",
  "message": "I would like to discuss a project."
}
```

Proposed test requirements: email and message required; mobile optional; trim text; validate email; agree on message length and phone rules before encoding them. For submission, exercise `422 { errors: { email: "Invalid email" } }`, `429 { message: "Too many requests" }`, and `500 { message: "Please try again later" }`. Model pending, success, and failure UI explicitly; these states are not present in the saved annotation contract. The proposed endpoint table is not an importable OpenAPI or Postman document.

## Focused Test Checklist

- Correct the canonical frame, name, and route in the app; re-export and verify the whole portfolio is in generation scope.
- Map navigation to section anchors; define the header CTA, card destinations, and social links. Do not invent detail-page designs.
- Add contact field bindings, submission action, agreed validation rules, and pending/success/failure behavior.
- If using dynamic content, add enter-triggered queries and list/text/image bindings; define loading, empty, and error states.
- Check the expected three case studies, four testimonials, and two recent-work items with controlled mock data.
- Test invalid inputs without sending a request, valid submission, duplicate-submit prevention, success feedback, field errors, rate limits, and retry after failure.
- Test keyboard navigation, form labels, focus visibility, error announcements, image alternatives, and narrow-screen layout.
- Export annotations, import into the same Figma file, and confirm API/binding/action preservation. Cross-file import is intentionally rejected.
- Review handoff diagnostics, then run generation, runtime, visual, behavior, and accessibility checks separately. None of those end-to-end checks was performed during this inspection.

## Export Verification

The portable package is checked against the saved revision using the app's `portableAnnotations` function and round-tripped through `importPortableAnnotations`. This verifies snapshot fidelity and import compatibility, not the completeness of the design's intended behavior. Saved app data and existing application source changes are left untouched.