import { useState } from 'react';

interface SiteFaqProps {
  items: readonly { q: string; a: string }[];
}

/** Sanfona de perguntas do site (landing, /pricing, /accuracy): a primeira abre. */
export default function SiteFaq({ items }: SiteFaqProps) {
  const [open, setOpen] = useState(0);
  return (
    <div className="site-faq">
      {items.map((item, index) => (
        <div key={item.q}>
          <button type="button" aria-expanded={open === index} onClick={() => setOpen(open === index ? -1 : index)}>
            {item.q}
            <span aria-hidden="true">
              <span key={open === index ? 'minus' : 'plus'}>{open === index ? '−' : '+'}</span>
            </span>
          </button>
          {open === index ? <p>{item.a}</p> : null}
        </div>
      ))}
    </div>
  );
}
