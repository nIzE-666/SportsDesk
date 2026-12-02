import { AlertTriangle, RefreshCw } from 'lucide-react';
import type { ComponentProps, ComponentType, ErrorInfo, ReactNode } from 'react';
import { Component, Fragment, createContext, lazy, useContext } from 'react';
import { Button } from '../kit';
import { recordUiError, type UiError } from '../lib/diagnostics';

let nextGeneration = 1;
const RetryGenerationContext = createContext(0);

/**
 * Wraps `React.lazy` so a failed dynamic import can be retried when its enclosing
 * `SectionBoundary` resets (via «Повторить», `resetKey` change, or remount).
 */
export function retryableLazy<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
): ComponentType<ComponentProps<T>> {
  let failedGeneration: number | null = null;
  let latestGeneration = 0;
  const makeLazy = () =>
    lazy(() =>
      loader().catch((error) => {
        failedGeneration = latestGeneration;
        throw error;
      }),
    );
  let LazyComponent = makeLazy();

  return function RetryableLazy(props: ComponentProps<T>) {
    const generation = useContext(RetryGenerationContext);
    if (failedGeneration !== null && generation !== failedGeneration) {
      failedGeneration = null;
      LazyComponent = makeLazy();
    }
    latestGeneration = generation;
    const ComponentToRender = LazyComponent as ComponentType<ComponentProps<T>>;
    return <ComponentToRender {...props} />;
  };
}

interface Props {
  children: ReactNode;
  resetKey: string;
  name?: string;
  onBack?: () => void;
  /** Optional custom fallback (e.g. `null` for silent optional overlays). */
  fallback?: ReactNode;
  /** Called before remounting children when the user clicks «Повторить». */
  onRetry?: () => void;
}
interface State {
  failed: boolean;
  resetKey: string;
  attempt: number;
  generation: number;
}
export class SectionBoundary extends Component<Props, State> {
  details: UiError | null = null;
  componentDidCatch(error: Error, info: ErrorInfo) {
    this.details = recordUiError(
      this.props.name ?? this.props.resetKey,
      error,
      info.componentStack ?? '',
    );
  }
  state: State = {
    failed: false,
    resetKey: this.props.resetKey,
    attempt: 0,
    generation: nextGeneration++,
  };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: Props, state: State) {
    return props.resetKey === state.resetKey
      ? null
      : { failed: false, resetKey: props.resetKey, attempt: 0, generation: nextGeneration++ };
  }
  render() {
    if (this.state.failed) {
      if (this.props.fallback !== undefined) return this.props.fallback;
      return (
        <section className="panel section-failure" role="alert">
          <AlertTriangle size={25} />
          <h2>{this.props.name ?? 'Раздел'} временно недоступен</h2>
          <p className="muted">
            Не удалось показать этот экран. Сохранённые настройки доступны; остальные разделы можно
            открыть через меню.
          </p>
          <div className="settings-actions">
            <Button
              variant="primary"
              icon={<RefreshCw size={15} />}
              onClick={() => {
                this.props.onRetry?.();
                this.setState((state) => ({
                  failed: false,
                  attempt: state.attempt + 1,
                  generation: nextGeneration++,
                }));
              }}
            >
              Повторить
            </Button>
            <Button
              onClick={async (event) => {
                const button = event.currentTarget;
                try {
                  await navigator.clipboard.writeText(JSON.stringify(this.details, null, 2));
                  button.textContent = 'Детали скопированы';
                } catch {
                  button.textContent = 'Копирование недоступно';
                }
              }}
            >
              Скопировать детали ошибки
            </Button>
            {this.props.onBack && <Button onClick={this.props.onBack}>Вернуться назад</Button>}
          </div>
        </section>
      );
    }
    return (
      <RetryGenerationContext.Provider value={this.state.generation}>
        <Fragment key={this.state.attempt}>{this.props.children}</Fragment>
      </RetryGenerationContext.Provider>
    );
  }
}
