import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[70vh] w-full max-w-3xl items-center px-5 py-16">
      <section className="w-full rounded-2xl border border-[var(--border-default)] bg-[var(--bg-paper)] p-8 shadow-[var(--shadow-cert)] sm:p-12">
        <p className="font-mono text-sm font-semibold tracking-[0.18em] text-[var(--tone-neutral)]">
          404 · 页面不存在
        </p>
        <h1 className="mt-4 text-3xl font-semibold tracking-tight text-[var(--ink-primary)] sm:text-4xl">
          没找到这个页面
        </h1>
        <p className="mt-4 max-w-xl leading-7 text-[var(--ink-secondary)]">
          地址可能写错了，或页面已移动。你可以回到 IPQC 首页检测 IP，或打开 Claude 网络环境检测。
        </p>
        <nav aria-label="常用页面" className="mt-8 flex flex-wrap gap-3">
          <Link
            className="rounded-lg bg-[var(--ink-primary)] px-5 py-3 text-sm font-medium text-[var(--ink-inverse)] transition-opacity hover:opacity-80"
            href="/"
          >
            返回首页
          </Link>
          <Link
            className="rounded-lg border border-[var(--border-strong)] px-5 py-3 text-sm font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
            href="/claude"
          >
            Claude 网络检测
          </Link>
        </nav>
      </section>
    </main>
  );
}
