import { SERVICE_EMAIL } from '../../lib/constants';

export const metadata = {
  alternates: { canonical: '/careers' },
  title: 'Careers',
  description: 'Job openings at Bargain Bay in Pickering: Business Development Manager (hybrid) and Sales Associate for the floor.'
};

const JOBS = [
  {
    title: 'Business Development Manager',
    meta: 'Full time · Hybrid · Pickering and the GTA',
    intro: 'Bring new business accounts to Bargain Bay and grow them: property managers, builders, contractors, realtors, retailers and resellers.',
    does: [
      'Find and contact new business customers by phone, email, LinkedIn and in person',
      'Book meetings and site visits, send quotes and follow up to a decision',
      'Set up reseller and volume accounts, and line up delivery and installation',
      'Keep your pipeline up to date and report on it every week'
    ],
    brings: [
      'Business-to-business sales or account management experience, with results you can point to',
      'Comfortable starting conversations and asking for the sale',
      'Organized and able to work on your own between the office, home and client visits',
      'A valid driver’s licence and a way to get to clients is an asset'
    ]
  },
  {
    title: 'Sales Associate, Showroom Floor',
    meta: 'Full time · On site · 1135 Squires Beach Rd, Pickering',
    intro: 'Help customers on our floor find the right appliance and take it from first question to paid invoice.',
    does: [
      'Greet customers, show units and explain condition, features and warranty',
      'Answer calls, texts and online enquiries, and follow up',
      'Write quotes and invoices, book deliveries and handle pickups',
      'Keep the floor clean, priced and well presented'
    ],
    brings: [
      'Friendly and confident with customers',
      'Retail or sales experience is an asset',
      'Comfortable with a phone and computer',
      'Available some evenings and weekends (we are open 10am to 8pm, 7 days)'
    ]
  }
];

const applyHref = (title) =>
  `mailto:${SERVICE_EMAIL}?subject=${encodeURIComponent(`Application: ${title}`)}`;

export default function CareersPage() {
  return (
    <div className="prose">
      <h1>Job openings</h1>
      <p>
        Bargain Bay sells name-brand appliances from our Pickering warehouse. To apply, email your
        resume to <a href={`mailto:${SERVICE_EMAIL}`}>{SERVICE_EMAIL}</a> with the job title in the subject line.
      </p>
      {JOBS.map((job) => (
        <section key={job.title}>
          <h2>{job.title}</h2>
          <p><b>{job.meta}</b></p>
          <p>{job.intro}</p>
          <p>What you will do:</p>
          <ul>{job.does.map((x) => <li key={x}>{x}</li>)}</ul>
          <p>What you bring:</p>
          <ul>{job.brings.map((x) => <li key={x}>{x}</li>)}</ul>
          <p><a className="btn primary" href={applyHref(job.title)} style={{ color: '#fff' }}>Apply for this job</a></p>
        </section>
      ))}
      <p>
        Looking for delivery or appliance repair work? See the openings at{' '}
        <a href="https://rssolutions.ca/careers">RS Solutions</a>.
      </p>
    </div>
  );
}
