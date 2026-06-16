import React from 'react';

interface State {
  hasError: boolean;
  error?: Error | null;
}

class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(_error: Error, _info: React.ErrorInfo) {
    // Optional: send to monitoring service
    // console.error('Uncaught error:', _error, _info);
  }

  reset() {
    this.setState({ hasError: false, error: null });
    // optionally reload the page to ensure a clean state
    // window.location.reload();
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 text-center shadow-sm">
            <h2 className="mb-2 text-base font-semibold text-slate-900">오류가 발생했습니다.</h2>
            <p className="mb-4 text-sm text-slate-600">화면 상태를 초기화하거나 새로고침해 주세요.</p>
            {import.meta.env.DEV && this.state.error?.message && (
              <p className="mb-4 rounded-md bg-slate-50 px-3 py-2 text-left text-xs text-slate-500">
                {this.state.error.message}
              </p>
            )}
            <div className="flex justify-center gap-2">
              <button
                type="button"
                onClick={this.reset}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-50"
              >
                닫기
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-800"
              >
                새로고침
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children as React.ReactElement;
  }
}

export default ErrorBoundary;
