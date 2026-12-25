"use client";

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ background: "#0b0907", color: "#f6f1e7", fontFamily: "system-ui, sans-serif", display: "grid", minHeight: "100vh", placeItems: "center", textAlign: "center", padding: "2rem" }}>
        <div>
          <h1 style={{ fontSize: "2rem", marginBottom: "1rem" }}>Something went wrong</h1>
          <p style={{ opacity: 0.7, marginBottom: "1.5rem" }}>We could not finish loading the page. Please try again.</p>
          <button onClick={reset} style={{ border: "1px solid #c9a45c", color: "#e9d5a3", background: "transparent", padding: "0.75rem 1.75rem", cursor: "pointer", textTransform: "uppercase", letterSpacing: "0.2em", fontSize: "0.7rem" }}>
            Reload page
          </button>
        </div>
      </body>
    </html>
  );
}
