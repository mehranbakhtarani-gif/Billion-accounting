import React, { useMemo, useState } from 'react';
import { Bot, Send, ShieldCheck, Sparkles, X } from 'lucide-react';
import { useAccounting } from '../context/AccountingContext';

type ChatMessage = { role: 'user' | 'assistant'; content: string };

const money = (value: number, unit: string) =>
  new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 0 }).format(Number.isFinite(value) ? value : 0) +
  (unit === 'IRT' ? ' تومان' : ' ریال');

export const AccountingAssistant: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const {
    profile, accounts, vouchers, invoices, cheques, products,
    trialBalance, incomeStatement, balanceSheet, auditReport,
  } = useAccounting();
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([
    { role: 'assistant', content: 'سلام. من دستیار مشاور حسابداری بیلیون هستم. می‌توانم گزارش‌ها و اطلاعات مالی موجود را تحلیل کنم، مغایرت‌ها و ریسک‌ها را توضیح بدهم و پیشنهاد بدهم. هیچ سند یا اطلاعاتی را ثبت، ویرایش یا حذف نمی‌کنم.' },
  ]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const snapshot = useMemo(() => {
    const accountRows = Array.isArray(trialBalance) ? trialBalance.slice(0, 80) : [];
    const recentVouchers = vouchers.slice(-20).map((v) => ({
      number: v.voucherNumber, date: v.date, description: v.description,
      status: v.status, type: v.voucherType,
      debit: v.lines.reduce((s, line) => s + (Number(line.debit) || 0), 0),
      credit: v.lines.reduce((s, line) => s + (Number(line.credit) || 0), 0),
    }));
    const invoiceSummary = invoices.reduce<Record<string, number>>((acc, inv) => {
      acc[inv.status] = (acc[inv.status] || 0) + 1;
      return acc;
    }, {});
    return {
      company: profile.companyName,
      fiscalYear: profile.fiscalYear,
      currencyUnit: profile.currencyUnit,
      counts: {
        accounts: accounts.length, vouchers: vouchers.length, invoices: invoices.length,
        cheques: cheques.length, products: products.length,
        draftVouchers: vouchers.filter((v) => v.status === 'draft').length,
        lowStockProducts: products.filter((p) => Number(p.stock) <= Number(p.reorderPoint ?? 0)).length,
      },
      invoiceStatuses: invoiceSummary,
      trialBalance: accountRows,
      incomeStatement,
      balanceSheet,
      audit: {
        score: auditReport.score,
        errors: auditReport.errorCount,
        warnings: auditReport.warningCount,
      },
      recentVouchers,
    };
  }, [profile, accounts, vouchers, invoices, cheques, products, trialBalance, incomeStatement, balanceSheet, auditReport]);

  const ask = async (text = question) => {
    const prompt = text.trim();
    if (!prompt || loading) return;
    setMessages((prev) => [...prev, { role: 'user', content: prompt }]);
    setQuestion('');
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/accounting-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: prompt, snapshot, history: messages.slice(-8) }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'پاسخی از سرویس هوش مصنوعی دریافت نشد.');
      setMessages((prev) => [...prev, { role: 'assistant', content: payload.answer }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ارتباط با دستیار برقرار نشد.');
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] bg-slate-950/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" dir="rtl">
      <section className="w-full sm:max-w-2xl h-[92dvh] sm:h-[88dvh] sm:max-h-[760px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 sm:rounded-2xl rounded-t-2xl shadow-2xl flex flex-col overflow-hidden">
        <header className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-teal-700 text-white flex items-center justify-center"><Bot className="w-5 h-5" /></div>
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">دستیار حسابداری بیلیون</h2>
              <p className="text-[11px] text-teal-700 dark:text-teal-400 flex items-center gap-1"><ShieldCheck className="w-3 h-3" /> حالت مشاور · فقط خواندنی</p>
            </div>
          </div>
          <button onClick={onClose} aria-label="بستن دستیار" className="p-2 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"><X className="w-4 h-4" /></button>
        </header>
        <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-200 border-b border-amber-100 dark:border-amber-900">
          دستیار فقط داده‌های خلاصه‌شده را برای تحلیل می‌خواند؛ هیچ دسترسی ثبت، ویرایش یا حذف ندارد.
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {messages.map((message, index) => (
            <div key={index} className={message.role === 'user' ? 'flex justify-start' : 'flex justify-end'}>
              <div className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-7 whitespace-pre-wrap ${message.role === 'user' ? 'bg-teal-700 text-white rounded-bl-sm' : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-br-sm'}`}>
                {message.content}
              </div>
            </div>
          ))}
          {loading && <div className="text-xs text-slate-500 flex items-center gap-2"><Sparkles className="w-4 h-4 animate-pulse" /> در حال تحلیل اطلاعات مالی…</div>}
          {error && <div role="alert" className="text-xs text-rose-600 dark:text-rose-400">{error}</div>}
          {messages.length === 1 && (
            <div className="flex flex-wrap gap-2 pt-2">
              {['وضعیت کلی سلامت مالی شرکت را تحلیل کن', 'مهم‌ترین ریسک‌های حسابداری چیست؟', 'تراز آزمایشی را بررسی کن', 'خلاصه سود و زیان را توضیح بده'].map((item) => (
                <button key={item} onClick={() => ask(item)} className="text-xs px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-slate-700 dark:text-slate-200">{item}</button>
              ))}
            </div>
          )}
        </div>
        <form onSubmit={(event) => { event.preventDefault(); void ask(); }} className="p-3 border-t border-slate-200 dark:border-slate-800 flex items-end gap-2">
          <textarea value={question} onChange={(event) => setQuestion(event.target.value)} rows={2} maxLength={1200} placeholder="سؤال حسابداری خود را به فارسی بنویسید…" className="flex-1 resize-none rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-teal-600" />
          <button type="submit" disabled={loading || !question.trim()} aria-label="ارسال سؤال" className="h-10 w-10 shrink-0 rounded-xl bg-teal-700 text-white flex items-center justify-center disabled:opacity-40"><Send className="w-4 h-4" /></button>
        </form>
      </section>
    </div>
  );
};
