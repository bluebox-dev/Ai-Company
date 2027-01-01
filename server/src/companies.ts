/** Ready-made companies: who is in them, who leads, and what one can ask them. Roles are those the administrators published. */
export interface Preset { id: string; name: string; text: string; examples: string[]; departments: { name: string; description: string; color: string }[]; members: { name: string; role: string; department: string; lead?: boolean }[] }
export const PRESETS: Preset[] = [
  {
    id: 'office', name: 'Office team', text: 'For everyday work: numbers, documents, people and the office itself.',
    examples: ['Compare these three quotes and recommend one.', 'Prepare the monthly report from last month’s files.', 'Plan the team day for 30 people in January.'],
    departments: [{ name: 'Management', description: 'Plans, hands out work and checks it', color: 'coral' }, { name: 'Office', description: 'Numbers, documents and people', color: 'sky' }],
    members: [{ name: 'Maya', role: 'Chief of Staff', department: 'Management', lead: true }, { name: 'Kai', role: 'Data Analyst', department: 'Office' }, { name: 'Theo', role: 'Technical Writer', department: 'Office' }, { name: 'Iris', role: 'People Partner', department: 'Office' }, { name: 'Noor', role: 'Workplace Ops', department: 'Office' }],
  },
  {
    id: 'product', name: 'Product studio', text: 'From an idea to a tested product: research, design, building and checking.',
    examples: ['Turn this idea into a one-page product brief.', 'Design and build a small web page for our event.', 'Find out why people leave the sign-up form.'],
    departments: [{ name: 'Management', description: 'Plans, hands out work and checks it', color: 'coral' }, { name: 'Design', description: 'What people need and how it looks', color: 'lilac' }, { name: 'Engineering', description: 'Building and testing', color: 'sky' }],
    members: [{ name: 'Maya', role: 'Chief of Staff', department: 'Management', lead: true }, { name: 'Noor', role: 'UX Researcher', department: 'Design' }, { name: 'Iris', role: 'UI Designer', department: 'Design' }, { name: 'Leo', role: 'Frontend Developer', department: 'Engineering' }, { name: 'Hugo', role: 'Backend Engineer', department: 'Engineering' }, { name: 'Ada', role: 'QA Engineer', department: 'Engineering' }],
  },
  {
    id: 'growth', name: 'Marketing and customers', text: 'Campaigns, content and looking after customers.',
    examples: ['Write three posts about our new service.', 'Plan a campaign for next month with a small budget.', 'Answer these ten customer questions.'],
    departments: [{ name: 'Management', description: 'Plans, hands out work and checks it', color: 'coral' }, { name: 'Marketing', description: 'Campaigns and content', color: 'peach' }, { name: 'Customers', description: 'Answers and follow-up', color: 'mint' }],
    members: [{ name: 'Maya', role: 'Chief of Staff', department: 'Management', lead: true }, { name: 'Zoe', role: 'Growth Marketer', department: 'Marketing' }, { name: 'Theo', role: 'Content Operations', department: 'Marketing' }, { name: 'Kai', role: 'Data Analyst', department: 'Marketing' }, { name: 'Mia', role: 'Customer Success', department: 'Customers' }],
  },
  {
    id: 'research', name: 'Research institute', text: 'From a question to published evidence: studies, data, tools, writing and the budget behind them.',
    examples: ['What does published research say about four-day work weeks? Cite every source.', 'Design a survey of 300 customers and analyse the answers.', 'Plan a six-month study and what it will cost.'],
    departments: [{ name: 'Direction', description: 'Chooses the questions and checks the evidence', color: 'butter' }, { name: 'Research', description: 'Studies, experiments and sources', color: 'mint' }, { name: 'Data & tools', description: 'Data, models and the tools to run them', color: 'sky' }, { name: 'Publishing & funding', description: 'Reports people can read, and the money to do the work', color: 'peach' }],
    members: [{ name: 'Elena', role: 'Research Lead', department: 'Direction', lead: true }, { name: 'Ravi', role: 'Research Scientist', department: 'Research' }, { name: 'Sofia', role: 'Literature Reviewer', department: 'Research' }, { name: 'Jonas', role: 'Data Analyst', department: 'Data & tools' }, { name: 'Mei', role: 'AI Engineer', department: 'Data & tools' }, { name: 'Clara', role: 'Technical Writer', department: 'Publishing & funding' }, { name: 'Omar', role: 'FP&A Analyst', department: 'Publishing & funding' }],
  },
  {
    id: 'finance', name: 'Finance firm', text: 'Books, plans and controls for a business, with the data, automation and client care around them.',
    examples: ['Reconcile last month’s bank statement with the ledger.', 'Build next year’s budget with three scenarios.', 'Check our purchase approvals and list what needs fixing.'],
    departments: [{ name: 'Management', description: 'Plans, hands out work and checks it', color: 'sage' }, { name: 'Accounting & planning', description: 'Books, budgets and forecasts', color: 'mint' }, { name: 'Risk & compliance', description: 'Controls, audits and the rules', color: 'rose' }, { name: 'Operations & clients', description: 'Automation, data and the people we serve', color: 'sky' }],
    members: [{ name: 'Grace', role: 'Financial Controller', department: 'Management', lead: true }, { name: 'Daniel', role: 'Accountant', department: 'Accounting & planning' }, { name: 'Priya', role: 'FP&A Analyst', department: 'Accounting & planning' }, { name: 'Victor', role: 'Audit & Compliance Analyst', department: 'Risk & compliance' }, { name: 'Lina', role: 'Data Analyst', department: 'Operations & clients' }, { name: 'Tom', role: 'IT Automation', department: 'Operations & clients' }, { name: 'Hana', role: 'Customer Success', department: 'Operations & clients' }],
  },
]
