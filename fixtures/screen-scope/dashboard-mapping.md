# Dashboard mapping

screen-01 route /route-01. Welcome back, John is static text. Do not load that heading from an API. The greeting, the first name, and the comma stay exactly as drawn.

On screen-01, clicking Get template calls GET /page. The click is the only event. There is no submit and no navigation after the call.

On /route-01, clicking Create report opens a modal. It does not call an API. Leave the success and failure lists empty.

GET /page returns the dashboard headline, subheadline, nav, and cta for screen-01. Headline is the large title. Subheadline is the line under it. Nav is the list of menu labels. Login and cta are label plus href.

On screen-01, Refresh dashboard calls GET /page. Refresh dashboard is named only in this document. It reloads the same dashboard payload.

/route-01 shows Menu Links. Get template sits in that menu. Bind the menu item, not the inner text slot named Button Text.

screen-01 keeps the date line static. It is not a field, it is not required, and it is not returned by GET /page.

On /route-01 the sidebar labels come from the nav array on GET /page. Do not invent extra links that the response does not contain.

screen-01 has no login form. Email and password are not on this frame. A failed GET /page does not show a login error here.

/route-01 uses the cta label from GET /page for the primary action in the page header. The header action is separate from Create report.

On screen-01, Open filters does not call an API. It only shows or hides the filter row that is already in the frame.

screen-02 route /route-02. The only frame is Group 1000004512. The dashboard buttons are outside this frame. Do not look on the cover page for them.

On screen-02, the heading stays as written in the frame. Nothing in that heading is loaded from a server.

/route-02 defines no click action. Do not add a call, a navigation, or a modal for the group itself.

On screen-02, Invite member calls POST /members. Email is required and must be an email. Role is admin or member.

On screen-02, Export members calls POST /members. The same payload is used. Email is required there as well.

screen-02 does not show Welcome back, John. That greeting belongs on the dashboard frame, and this group does not contain it.

/route-02 has no menu named Menu Links and no control named Get template.

POST /reports creates a report. The body needs a title and an owner. Title is required. This call belongs to billing, not the dashboard.

GET /templates downloads a file. Pass templateId. This is a file download, not the dashboard load.

PATCH /settings saves the display name. The display name is required. Theme is dark or light.

GET the unread count before opening notifications.

POST /notifications marks the listed ids as read. The ids array is required. This belongs on the notification screen.

PATCH /profile saves displayName and email. Email format is required. Display name is required. This is the profile screen.

POST /comments adds a comment. The body is required. ReportId selects the report. This is not a dashboard click.

GET /widgets lists pinned cards for a different product screen. Name is required on each card. Do not place these cards on the dashboard frame.

DELETE /sessions revokes one session. SessionId is required. This is the security screen.

GET /audit lists actions for an actor. The actor query is optional. This is the audit screen.

DELETE /account closes the account on screen-03 route /route-03. The confirm field must equal delete.

POST /invoices sends a receipt. The amount is required. The invoice number is returned with the amount.

POST /api/auth/login signs the user in. Email format is required. Password is required. Password must be at least 8 characters. This is the login screen.

GET /customers searches customers. The query q is required. Results are a name list.

The help center explains how an admin reads charts, changes a theme, and invites a coworker. It names no screen id and no API path.

The dark admin canvas uses a 12px radius, Inter, and a near-black background. Cards have a soft border. None of that text names a screen or an API path.

Empty states use a short sentence and one quiet action. Loading uses a thin bar. Neither state is a button on the dashboard frame.
