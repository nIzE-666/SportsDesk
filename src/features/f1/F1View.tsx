import { Suspense } from 'react';
import { viewState } from '../../lib/viewState';
import { PageFrame } from '../../components/PageFrame';
import { SectionBoundary, retryableLazy } from '../../components/SectionBoundary';
import { Calendar } from './Calendar';
import './f1.css';
import { DriverPortraitsProvider } from './DriverPortraits';
import { f1TabFor, type TabId } from './f1Tabs';
import { Overview } from './Overview';
import { SeasonProvider, useSeason } from './SeasonContext';
import { State } from './shared';
import { Standings } from './Standings';
import { SourceRefresh, SourceSummary, SourceSummaryProvider } from './SourceSummary';

export type { TabId } from './f1Tabs';

const F1Analysis = retryableLazy(() =>
  import('./F1Analysis').then((module) => ({ default: module.F1Analysis })),
);

function F1Shell({ tab, onTabChange }: { tab: TabId; onTabChange: (tab: TabId) => void }) {
  const setTab = (next: TabId) => onTabChange(next);
  const { year, setYear, years } = useSeason();
  const activeTab = f1TabFor(tab);

  return (
    <PageFrame page={`f1.${year}.${activeTab.id}`}>
      <div className="f1-root">
        <div className="f1-toolbar">
          <div className="broadcast-f1-heading">
            <h2 className="screen-title">{activeTab.label}</h2>
          </div>
          <label className="f1-muted f1-season">
            Сезон
            <select
              className="f1-select"
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              aria-label="Сезон Формулы 1"
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
          <SourceRefresh />
        </div>

        {tab === 'overview' ? (
          <Overview
            onOpenCalendar={(round) => {
              viewState.write(`f1.${year}.calendar.round`, Number(round));
              viewState.write(`f1.${year}.calendar.filter`, 'all');
              setTab('calendar');
            }}
            onOpenStandings={() => setTab('standings')}
          />
        ) : null}
        {tab === 'calendar' ? <Calendar /> : null}
        {tab === 'standings' ? <Standings /> : null}
        {tab === 'compare' || tab === 'pace' || tab === 'session' ? (
          <SectionBoundary resetKey={`f1.${year}.${tab}`} name="Анализ Формулы 1">
            <Suspense fallback={<State kind="loading" title="Загрузка разбора…" />}>
              <F1Analysis mode={tab} onModeChange={setTab} />
            </Suspense>
          </SectionBoundary>
        ) : null}

        <SourceSummary />
      </div>
    </PageFrame>
  );
}

export function F1View(props: { tab: TabId; onTabChange: (tab: TabId) => void }) {
  return (
    <SeasonProvider>
      <DriverPortraitsProvider>
        <SourceSummaryProvider>
          <F1Shell {...props} />
        </SourceSummaryProvider>
      </DriverPortraitsProvider>
    </SeasonProvider>
  );
}

export default F1View;
