import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch, useLocation } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import Home from "./pages/Home";
import ManagerChecklist from "./pages/ManagerChecklist";
import LoginPage from "./pages/LoginPage";
import SettingsPage from "./pages/SettingsPage";
import React from "react";

function ProtectedRoute({ component: Component, adminOnly = false }: { component: React.ComponentType; adminOnly?: boolean }) {
  const { isAuthenticated, isAdmin, user, isLoading } = useAuth();
  const [, setLocation] = useLocation();

  React.useEffect(() => {
    if (!isLoading) {
      if (!isAuthenticated) {
        setLocation('/login');
      } else if (user?.mustChangePassword) {
        setLocation('/login');
      } else if (adminOnly && !isAdmin) {
        setLocation('/gerente');
      }
    }
  }, [isAuthenticated, isAdmin, user, isLoading, adminOnly, setLocation]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-slate-500 text-sm">
        Carregando autenticação...
      </div>
    );
  }

  if (!isAuthenticated || user?.mustChangePassword || (adminOnly && !isAdmin)) {
    return null;
  }

  return <Component />;
}

function Router() {
  return (
    <Switch>
      <Route path="/login" component={LoginPage} />
      <Route path="/" component={() => <ProtectedRoute component={Home} adminOnly={false} />} />
      <Route path="/configuracoes" component={() => <ProtectedRoute component={SettingsPage} adminOnly={true} />} />
      <Route path="/gerente" component={() => <ProtectedRoute component={ManagerChecklist} adminOnly={false} />} />
      <Route path="/404" component={NotFound} />
      {/* Fallback */}
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light">
        <TooltipProvider>
          <Toaster position="top-right" richColors />
          <AuthProvider>
            <Router />
          </AuthProvider>
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
