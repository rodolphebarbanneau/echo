export default function NotFound() {
  return (
    <main className="not-found container">
      <img src="/brand/echo-mark.svg" width="56" height="56" alt="" />
      <h1>This orbit is empty.</h1>
      <p>We couldn’t find the page you requested.</p>
      <div>
        <a className="btn btn-primary" href="/">
          Back to Echo
        </a>
        <a className="btn btn-ghost" href="/docs/">
          Read the docs
        </a>
      </div>
    </main>
  );
}
