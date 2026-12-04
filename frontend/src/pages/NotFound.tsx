import { Link } from 'react-router-dom';

export function NotFound() {
  return (
    <div className="page not-found">
      <span className="eyebrow">404</span>
      <h1>This screen is not connected.</h1>
      <p>The page you asked for does not exist. The virtual deck, however, is still running.</p>
      <div className="cta-actions">
        <Link to="/" className="btn btn-primary btn-lg">
          Back to the deck
        </Link>
        <Link to="/faq" className="btn btn-secondary btn-lg">
          Read the FAQ
        </Link>
      </div>
    </div>
  );
}
