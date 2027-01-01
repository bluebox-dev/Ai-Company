/**
 * Outside services with a public MCP server, offered to administrators under Admin → Connectors (all off until switched
 * on). `auth` is how each one signs in, found by asking the service (deploy/probe-connectors.mjs): oauth = it registers
 * this platform by itself; app = it needs the organisation's own app; none = no sign-in. Descriptions are our own.
 */
export interface CatalogEntry { id: string; title: string; group: string; description: string; url: string; auth: 'oauth' | 'app' | 'none'; app?: string; needsName?: boolean }

/**
 * Probed 2026-12-18 by registering for real (deploy/probe-connectors.mjs). Not listed: it registers this platform by
 * itself, at any return address. NEEDS_APP: no self-registration, or only for clients the service approved.
 */
const NEEDS_APP = new Set(['box', 'crunchbase', 'darwinbox', 'docusign', 'hubspot', 'meistertask', 'ngrok', 'pagerduty', 'pitch', 'render', 'xero', 'zendesk', 'zoom', 'zoom-docs', 'zoom-whiteboard',
  'adobe', 'brevo', 'dropbox', 'figma', 'gamma', 'gong', 'highspot', 'intercom', 'lusha', 'pipedrive', 'pitchbook', 'quickbooks', 'semrush', 'square', 'vercel', 'zoominfo'])
/** These register by themselves only when the return address is a name, not an IP address (Admin → Connectors). */
const NEEDS_NAME = new Set(['airtable', 'clickup', 'mapbox', 'otter', 'similarweb', 'vanta', 'workfront'])
const NO_SIGN_IN = new Set(['context7', 'deel', 'exa', 'excalidraw', 'shopify', 'squarespace', 'twilio-docs'])
/** Services that share one app at their provider. */
const SHARED_APP: Record<string, string> = { zoom: 'zoom', 'zoom-docs': 'zoom', 'zoom-whiteboard': 'zoom' }

const E = (group: string, list: [string, string, string, string][]): CatalogEntry[] =>
  list.map(([id, title, description, url]) => ({ id, title, group, description, url, auth: NEEDS_APP.has(id) ? 'app' : NO_SIGN_IN.has(id) ? 'none' : 'oauth', ...(SHARED_APP[id] ? { app: SHARED_APP[id] } : {}), ...(NEEDS_NAME.has(id) ? { needsName: true } : {}) }))

export const MORE_SERVICES: CatalogEntry[] = [
  ...E('Work tools', [
    ['clickup', 'ClickUp', 'Tasks, docs and goals of your workspace.', 'https://mcp.clickup.com/mcp'],
    ['monday', 'monday.com', 'Boards, items and project status.', 'https://mcp.monday.com/mcp'],
    ['airtable', 'Airtable', 'Bases, tables and records.', 'https://mcp.airtable.com/mcp'],
    ['trello', 'Trello', 'Boards, lists and cards.', 'https://mcp.trello.com/v1'],
    ['todoist', 'Todoist', 'Personal and team task lists.', 'https://ai.todoist.net/mcp'],
    ['meistertask', 'MeisterTask', 'Projects, tasks and checklists.', 'https://mcp.meistertask.com/mcp'],
    ['hive', 'Hive', 'Projects, actions and approvals.', 'https://hive-mind.hive.com/mcp'],
    ['readwise', 'Readwise', 'Saved highlights and reading list.', 'https://mcp2.readwise.io/mcp'],
    ['workfront', 'Adobe Workfront', 'Work planning, projects and proofing.', 'https://mcp.workfront.adobe.com/mcp/v1/workfront'],
  ]),
  ...E('Files & documents', [
    ['box', 'Box', 'Files and folders in Box.', 'https://mcp.box.com/'],
    ['dropbox', 'Dropbox', 'Files, folders and shared links.', 'https://mcp.dropbox.com/claude_app_mcp'],
    ['docusign', 'Docusign', 'Envelopes, templates and signing status.', 'https://mcp.docusign.com/mcp'],
    ['pandadoc', 'PandaDoc', 'Proposals, quotes and contracts.', 'https://mcp.pandadoc.com/v1/mcp'],
    ['jotform', 'Jotform', 'Forms and their submissions.', 'https://mcp.jotform.com/mcp-app'],
    ['jotform-sign', 'Jotform Sign', 'Documents sent for e-signature.', 'https://mcp.jotform.com/mcp-sign-v1'],
    ['surveymonkey', 'SurveyMonkey', 'Surveys and their responses.', 'https://mcp.surveymonkey.com/mcp'],
  ]),
  ...E('Design', [
    ['figma', 'Figma', 'Design files and their structure.', 'https://mcp.figma.com/mcp'],
    ['canva', 'Canva', 'Designs: find, fill in and export.', 'https://mcp.canva.com/mcp'],
    ['miro', 'Miro', 'Whiteboards, diagrams and docs.', 'https://mcp.miro.com/'],
    ['lucid', 'Lucid', 'Lucidchart and Lucidspark documents.', 'https://mcp.lucid.app/mcp'],
    ['excalidraw', 'Excalidraw', 'Hand-drawn style diagrams.', 'https://mcp.excalidraw.com/mcp'],
    ['whimsical', 'Whimsical', 'Flowcharts, mind maps and wireframes.', 'https://mcp.whimsical.com/mcp'],
    ['gamma', 'Gamma', 'Presentations and documents from a prompt.', 'https://mcp.gamma.app/mcp'],
    ['pitch', 'Pitch', 'Presentation decks and their slides.', 'https://mcp.pitch.com/mcp'],
    ['adobe', 'Adobe', 'Acrobat and Adobe creative tools.', 'https://adobe-creativity.adobe.io/mcp'],
    ['frontify', 'Frontify', 'Brand guidelines and assets.', 'https://mcp.frontify-integrations.com/mcp'],
  ]),
  ...E('Meetings', [
    ['zoom', 'Zoom', 'Meetings, recordings and summaries.', 'https://mcp.zoom.us/mcp/zoom/streamable'],
    ['zoom-whiteboard', 'Zoom Whiteboard', 'Whiteboards in Zoom.', 'https://mcp.zoom.us/mcp/whiteboard/streamable'],
    ['zoom-docs', 'Zoom Docs', 'Documents and tables in Zoom.', 'https://mcp.zoom.us/mcp/canvas/streamable'],
    ['fireflies', 'Fireflies', 'Meeting transcripts and summaries.', 'https://api.fireflies.ai/mcp'],
    ['granola', 'Granola', 'Meeting notes and transcripts.', 'https://mcp.granola.ai/mcp'],
    ['otter', 'Otter.ai', 'Meeting transcripts and notes.', 'https://mcp.otter.ai/mcp'],
    ['read-ai', 'Read AI', 'Meeting reports and action items.', 'https://api.read.ai/mcp'],
    ['calendly', 'Calendly', 'Event types, bookings and availability.', 'https://mcp.calendly.com/'],
  ]),
  ...E('Sales & CRM', [
    ['hubspot', 'HubSpot', 'Contacts, companies and deals.', 'https://mcp.hubspot.com/anthropic'],
    ['attio', 'Attio', 'Records, notes and tasks of your CRM.', 'https://mcp.attio.com/mcp'],
    ['pipedrive', 'Pipedrive', 'Deals, people and activities.', 'https://mcp.pipedrive.ai/mcp'],
    ['apollo', 'Apollo.io', 'Prospects, enrichment and sequences.', 'https://mcp.apollo.io/mcp'],
    ['clay', 'Clay', 'Find and enrich companies and contacts.', 'https://api.clay.com/v3/mcp'],
    ['gong', 'Gong', 'Answers about accounts and deals from calls.', 'https://mcp.gong.io/mcp'],
    ['outreach', 'Outreach', 'Prospects, sequences and emails.', 'https://api.outreach.io/mcp/'],
    ['zoominfo', 'ZoomInfo', 'Company and contact data.', 'https://mcp.zoominfo.com/mcp'],
    ['lusha', 'Lusha', 'Contact and company enrichment.', 'https://mcp.lusha.com/mcp/claude'],
    ['crunchbase', 'Crunchbase', 'Company data and market signals.', 'https://mcp.crunchbase.com/'],
    ['pitchbook', 'PitchBook', 'Companies, deals and investors.', 'https://premium.mcp.pitchbook.com/mcp'],
    ['highspot', 'Highspot', 'Sales content and deal answers.', 'https://mcp.highspot.com/mcp'],
  ]),
  ...E('Customer support', [
    ['intercom', 'Intercom', 'Conversations and contacts.', 'https://mcp.intercom.com/mcp'],
    ['zendesk', 'Zendesk', 'Tickets and help-center articles.', 'https://mcp.zendesk.com/integrations/mcp'],
  ]),
  ...E('Marketing & web', [
    ['klaviyo', 'Klaviyo', 'Campaigns, flows and metrics.', 'https://mcp.klaviyo.com/mcp'],
    ['mailchimp', 'Mailchimp', 'Email campaigns.', 'https://ai-inc.mailchimp.com/claude/mcp/v2'],
    ['brevo', 'Brevo', 'Contacts, lists and campaigns.', 'https://mcp.brevo.com/v1/anthropic/mcp'],
    ['semrush', 'Semrush', 'Keywords, traffic and competitors.', 'https://mcp.semrush.com/claude/v1/mcp'],
    ['ahrefs', 'Ahrefs', 'SEO and backlink data.', 'https://api.ahrefs.com/mcp/mcp'],
    ['similarweb', 'Similarweb', 'Website and app traffic data.', 'https://mcp.similarweb.com/'],
    ['typefully', 'Typefully', 'Drafts and scheduled social posts.', 'https://mcp.typefully.com/mcp'],
    ['webflow', 'Webflow', 'Site pages and CMS content.', 'https://mcp.webflow.com/mcp'],
    ['wix', 'Wix', 'Wix sites and stores.', 'https://mcp.wix.com/mcp'],
    ['squarespace', 'Squarespace', 'Domain name search (public; no account).', 'https://mcp.squarespace.com/mcp'],
    ['shopify', 'Shopify', 'Help setting up a store, with sample catalogs (public; no account).', 'https://setup.shopify.com/mcp'],
    ['contentful', 'Contentful', 'Content types, entries and assets.', 'https://mcp.contentful.com/mcp'],
  ]),
  ...E('Finance', [
    ['stripe', 'Stripe', 'Payments, customers and balances.', 'https://mcp.stripe.com/'],
    ['paypal', 'PayPal', 'Invoices, products and disputes.', 'https://mcp.paypal.com/mcp'],
    ['square', 'Square', 'Payments and merchant data.', 'https://mcp.squareup.com/mcp'],
    ['ramp', 'Ramp', 'Spend, expenses and bills.', 'https://ramp-mcp-remote.ramp.com/mcp'],
    ['quickbooks', 'QuickBooks', 'Accounts, invoices and reports.', 'https://mcp.quickbooks.intuit.com/mcp/smb'],
    ['xero', 'Xero', 'Financial position, invoices and reports.', 'https://mcp.xero.com/mcp'],
    ['brex', 'Brex', 'Cards, expenses and limits.', 'https://api.brex.com/mcp'],
    ['mercury', 'Mercury', 'Accounts, transactions and payments.', 'https://mcp.mercury.com/mcp'],
  ]),
  ...E('People & HR', [
    ['deel', 'Deel', 'Employment cost and take-home pay calculators (public; no account).', 'https://api.letsdeel.com/mcp'],
    ['gusto', 'Gusto', 'Employees, payroll and time.', 'https://mcp.api.gusto.com/anthropic'],
    ['greenhouse', 'Greenhouse', 'Candidates, jobs and interviews.', 'https://mcp.greenhouse.io/mcp'],
    ['darwinbox', 'Darwinbox', 'Leave, attendance and hiring.', 'https://mcp.darwinbox.com/mcp/all'],
  ]),
  ...E('Developers', [
    ['sentry', 'Sentry', 'Errors, issues and releases.', 'https://mcp.sentry.dev/mcp'],
    ['vercel', 'Vercel', 'Projects and deployments.', 'https://mcp.vercel.com/'],
    ['netlify', 'Netlify', 'Sites and deploys.', 'https://mcp.netlify.com/mcp'],
    ['cloudflare', 'Cloudflare', 'Your Cloudflare account and Workers.', 'https://mcp.cloudflare.com/mcp'],
    ['supabase', 'Supabase', 'Databases, auth and storage.', 'https://mcp.supabase.com/mcp'],
    ['neon', 'Neon', 'Serverless Postgres projects.', 'https://mcp.neon.tech/mcp'],
    ['render', 'Render', 'Services, databases and deploys.', 'https://mcp.render.com/mcp'],
    ['railway', 'Railway', 'Projects, deployments and logs.', 'https://mcp.railway.com/'],
    ['postman', 'Postman', 'API collections and workspaces.', 'https://mcp.postman.com/minimal'],
    ['pagerduty', 'PagerDuty', 'Incidents, services and on-call.', 'https://mcp.pagerduty.com/mcp'],
    ['honeycomb', 'Honeycomb', 'Traces, queries and SLOs.', 'https://mcp.honeycomb.io/mcp'],
    ['grafana', 'Grafana Cloud', 'Metrics, logs, traces and alerts.', 'https://mcp.grafana.com/mcp'],
    ['newrelic', 'New Relic', 'Telemetry and incidents.', 'https://mcp.newrelic.com/mcp/'],
    ['posthog', 'PostHog', 'Product analytics and insights.', 'https://mcp.posthog.com/mcp'],
    ['jam', 'Jam', 'Bug reports with logs and recordings.', 'https://mcp.jam.dev/mcp'],
    ['expo', 'Expo', 'Mobile app builds and releases.', 'https://mcp.expo.dev/mcp'],
    ['ngrok', 'ngrok', 'Endpoints, traffic policy and logs.', 'https://mcp.ngrok.com/mcp'],
    ['context7', 'Context7', 'Current documentation of code libraries.', 'https://mcp.context7.com/mcp'],
    ['resend', 'Resend', 'Transactional and marketing email.', 'https://mcp.resend.com/'],
    ['twilio-docs', 'Twilio docs', 'Find the right Twilio API.', 'https://mcp.twilio.com/docs'],
  ]),
  ...E('Data', [
    ['motherduck', 'MotherDuck', 'DuckDB databases in the cloud.', 'https://api.motherduck.com/mcp'],
    ['datahub', 'DataHub', 'Data catalog and lineage.', 'https://mcp.datahub.com/mcp'],
    ['thoughtspot', 'ThoughtSpot', 'Questions answered from your data.', 'https://agent.thoughtspot.app/mcp'],
    ['mapbox', 'Mapbox', 'Maps, places and routes.', 'https://mcp.mapbox.com/mcp'],
  ]),
  ...E('Web research', [
    ['exa', 'Exa', 'Web and code search.', 'https://mcp.exa.ai/mcp'],
    ['firecrawl', 'Firecrawl', 'Search and extract web pages.', 'https://mcp.firecrawl.dev/v2/mcp-search'],
    ['apify', 'Apify', 'Ready-made scrapers for any website.', 'https://mcp.apify.com/'],
    ['tavily', 'Tavily', 'Search, extract and crawl the web.', 'https://mcp.tavily.com/mcp'],
    ['alphaxiv', 'alphaXiv', 'Search and read arXiv papers.', 'https://api.alphaxiv.org/mcp/v1'],
  ]),
  ...E('Automation', [
    ['zapier', 'Zapier', 'Actions and workflows across thousands of apps.', 'https://mcp.zapier.com/api/v1/connect'],
    ['make', 'Make', 'Scenarios and automations.', 'https://mcp.make.com/'],
  ]),
  ...E('Security & compliance', [
    ['vanta', 'Vanta', 'Controls, tests and evidence.', 'https://mcp.vanta.com/mcp'],
  ]),
]
