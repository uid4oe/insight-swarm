import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
	children: ReactNode;
	resetKey?: string | null;
	onReset?: () => void;
	onError?: (error: Error) => void;
	fallback?: ReactNode | ((error: Error, reset: () => void) => ReactNode);
}

interface State {
	hasError: boolean;
	error: Error | null;
	prevResetKey?: string | null;
}

export class ErrorBoundary extends Component<Props, State> {
	state: State = { hasError: false, error: null, prevResetKey: this.props.resetKey };

	static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
		if (props.resetKey !== state.prevResetKey) {
			return { hasError: false, error: null, prevResetKey: props.resetKey };
		}
		return null;
	}

	static getDerivedStateFromError(error: Error): Partial<State> {
		return { hasError: true, error };
	}

	componentDidCatch(error: Error, info: ErrorInfo): void {
		console.error("[ErrorBoundary]", error, info.componentStack);
		this.props.onError?.(error);
	}

	private handleReset = () => {
		this.setState({ hasError: false, error: null });
		this.props.onReset?.();
	};

	render() {
		if (this.state.hasError) {
			const error = this.state.error ?? new Error("An unexpected error occurred.");
			if (this.props.fallback !== undefined) {
				return typeof this.props.fallback === "function"
					? this.props.fallback(error, this.handleReset)
					: this.props.fallback;
			}
			return (
				<div role="alert" className="flex h-full items-center justify-center bg-bg p-8">
					<div className="max-w-md text-center">
						<div className="icon-circle-error mx-auto mb-4">
							<svg
								aria-hidden="true"
								width="20"
								height="20"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
							>
								<circle cx="12" cy="12" r="10" />
								<line x1="15" y1="9" x2="9" y2="15" />
								<line x1="9" y1="9" x2="15" y2="15" />
							</svg>
						</div>
						<h2 className="mb-2 text-label text-error">Something went wrong</h2>
						<p className="mb-5 text-body-secondary">{error.message}</p>
						<button type="button" onClick={this.handleReset} className="btn-ghost">
							Try again
						</button>
					</div>
				</div>
			);
		}
		return this.props.children;
	}
}
