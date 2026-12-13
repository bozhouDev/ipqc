import { ArrowUpRight, ChevronDown } from 'lucide-react';
import Link from 'next/link';
import benchmark from '@/lib/tools/benchmark.json';
import { examplesDate, readings, type ReadingId } from '@/lib/tools/reading';
import s from './reading.module.css';

export function ToolReading({ id }: { id: ReadingId }) {
  const en = id.startsWith('en/');
  const { heading, steps, example, questions, reference } = readings[id];
  const [label, href] = reference;
  const date = id === 'benchmarks' ? benchmark.runDate : examplesDate;

  return (
    <article className={s.reading} aria-labelledby="result-guide">
      <section>
        <h2 id="result-guide">{heading}</h2>
        <ol>
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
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
              {q}
              <ChevronDown size={16} aria-hidden />
            </summary>
            <p>{a}</p>
          </details>
        ))}
        <a href="#tool-start">
          {en ? 'Back to the test ↑' : id === 'benchmarks' ? '返回样本表 ↑' : '返回检测 ↑'}
        </a>
      </section>
    </article>
  );
}
