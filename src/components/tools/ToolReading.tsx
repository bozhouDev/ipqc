import { ArrowUpRight, ChevronDown } from 'lucide-react';
import Link from 'next/link';
import { JsonLd } from '@/components/seo/JsonLd';
import benchmark from '@/lib/tools/benchmark.json';
import { examplesDate, readings, type ReadingId } from '@/lib/tools/reading';
import s from './reading.module.css';

interface ReadingMatrix {
  title: string;
  headers: [string, string, string];
  rows: [string, string, string][];
}

interface ReadingEntry {
  heading: string;
  steps: [string, string, string] | string[];
  matrix?: ReadingMatrix;
  example: { title: string; observation: string; interpretation: string };
  questions: [question: string, answer: string][];
  reference: [label: string, url: string];
}

export function ToolReading({
  id,
  leadFaq,
}: {
  id: ReadingId | 'en/benchmarks';
  leadFaq?: [string, string];
}) {
  const entry = (readings as Record<string, ReadingEntry | undefined>)[id];
  if (!entry) return null;

  const en = id.startsWith('en/');
  const { heading, steps, matrix, example, questions, reference } = entry;
  const [label, href] = reference;
  const date = id === 'benchmarks' || id === 'en/benchmarks' ? benchmark.runDate : examplesDate;
  const faqEntities = [...(leadFaq ? [leadFaq] : []), ...questions];

  return (
    <article className={s.reading} aria-labelledby="result-guide">
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: faqEntities.map(([q, a]) => ({
            '@type': 'Question',
            name: q,
            acceptedAnswer: {
              '@type': 'Answer',
              text: a,
            },
          })),
        }}
      />
      <section>
        <h2 id="result-guide">{heading}</h2>
        <ol>
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        {matrix && (
          <div className={s.matrix}>
            <h3>{matrix.title}</h3>
            <div className={s.tableWrap}>
              <table>
                <thead>
                  <tr>
                    {matrix.headers.map((header) => (
                      <th scope="col" key={header}>
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.rows.map((row, idx) => (
                    <tr key={idx}>
                      <th scope="row">{row[0]}</th>
                      <td>{row[1]}</td>
                      <td>{row[2]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        <figure>
          <figcaption>
            {en ? 'Test example' : '实测案例'}
            <time dateTime={date}>{date}</time>
          </figcaption>
          <h3>{example.title}</h3>
          <p>{example.observation}</p>
          <p>{example.interpretation}</p>
        </figure>
        {href.startsWith('/') ? (
          <Link href={href}>
            {label} <ArrowUpRight size={15} />
          </Link>
        ) : (
          <a href={href} target="_blank" rel="noopener noreferrer">
            {label} <ArrowUpRight size={15} />
          </a>
        )}
      </section>
      <section aria-labelledby="tool-faq">
        <h2 id="tool-faq">{en ? 'Frequently asked questions' : '常见问题'}</h2>
        {questions.map(([q, a]) => (
          <details data-tool-faq key={q}>
            <summary>
              <h3>{q}</h3>
              <ChevronDown size={16} aria-hidden />
            </summary>
            <p>{a}</p>
          </details>
        ))}
        <a href="#tool-start">
          {en
            ? id === 'en/benchmarks'
              ? 'Back to benchmark table ↑'
              : 'Back to the test ↑'
            : id === 'benchmarks'
              ? '返回样本表 ↑'
              : '返回检测 ↑'}
        </a>
      </section>
    </article>
  );
}
