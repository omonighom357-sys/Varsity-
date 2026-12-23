import React from 'react';

import { BrandMark } from './BrandMark';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || 'An unexpected error occurred.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#080808] p-6 text-[#F5F2EA]">
          <div className="ve-obsidian-card ve-modal-enter relative max-w-md overflow-hidden rounded-2xl p-8">
            <div className="pointer-events-none absolute inset-x-10 top-0 h-px ve-gold-hairline" />
            <BrandMark variant="dark" size={24} />
            <h1 className="mt-5 font-display text-xl font-semibold text-[#F5F2EA]">Something interrupted this page</h1>
            <p className="mt-2 text-sm leading-relaxed text-[#A6A198]">
              Please reload to continue. Your completed lessons and submitted examination attempts remain saved.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="ve-btn-gold mt-6 rounded-full px-5 py-2.5 text-sm font-semibold cursor-pointer"
            >
              Reload VARSITY EDGE
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
