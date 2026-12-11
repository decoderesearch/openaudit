import type { Credit } from '@openaudit/spec';
import { ExternalLink } from 'lucide-react';

/** Credits as names joined with ", ", each a link to its page when it has one. */
export function CreditNames({ credits, className }: { credits: Credit[]; className?: string }) {
  return (
    <span className={className}>
      {credits.map((c, i) => (
        <span key={`${c.name}-${i}`}>
          {i > 0 && ', '}
          {c.url ? (
            <a
              href={c.url}
              target="_blank"
              rel="nofollow noopener noreferrer"
              className="inline-flex items-center gap-x-0.5 hover:text-sky-800 hover:underline"
            >
              {c.name}
              <ExternalLink className="size-2.5" aria-hidden />
            </a>
          ) : (
            c.name
          )}
        </span>
      ))}
    </span>
  );
}
