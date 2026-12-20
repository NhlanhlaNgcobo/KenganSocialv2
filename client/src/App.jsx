import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { WorkspaceProvider } from './context/WorkspaceContext';
import { ThemeProvider } from './context/ThemeContext';
import AuthGuard from './components/auth/AuthGuard';
import DashboardLayout from './components/layout/DashboardLayout';
const LoginPage = lazy(() => import('./pages/LoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));

import {
  Link2,
  FileVideo,
  Calendar,
  Sparkles,
  BarChart3,
  Zap,
  Users,
  CreditCard,
  Settings,
  Film,
  Bot,
  Repeat2,
} from 'lucide-react';
import ViewTabs, { RedirectToView } from './components/layout/ViewTabs';

import './index.css';
import DialogHost from './components/dialog/DialogHost';

import LandingPage from './pages/LandingPage';
const PricingPage = lazy(() => import('./pages/PricingPage'));
const AboutPage = lazy(() => import('./pages/AboutPage'));
const HelpCenterPage = lazy(() => import('./pages/HelpCenterPage'));
const DeletionStatusPage = lazy(() => import('./pages/DeletionStatusPage'));
const ConsentPage = lazy(() => import('./pages/ConsentPage'));
const ConnectionsPage = lazy(() => import('./pages/ConnectionsPage'));
const ContentStudioPage = lazy(() => import('./pages/ContentStudioPage'));
const CalendarPage = lazy(() => import('./pages/Calendar/CalendarPage'));
const AiToolsPage = lazy(() => import('./pages/AiToolsPage'));
const AnalyticsDashboard = lazy(() => import('./pages/Analytics/AnalyticsDashboard'));
const AutomationPage = lazy(() => import('./pages/AutomationPage'));
const LeadsBoard = lazy(() => import('./pages/Leads/LeadsBoard'));
const BillingPage = lazy(() => import('./pages/BillingPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const VideoEditorPage = lazy(() => import('./pages/VideoEditorPage'));
const LegalPage = lazy(() => import('./pages/LegalPage'));
const OnboardingPage = lazy(() => import('./pages/OnboardingPage'));
const TrendingFeed = lazy(() => import('./pages/Trending/TrendingFeed'));
const DMManager = lazy(() => import('./pages/DM/DMManager'));
const ClipsPage = lazy(() => import('./pages/Clips/ClipsPage'));
const PodcastPage = lazy(() => import('./pages/Podcast/PodcastPage'));
const RepurposePage = lazy(() => import('./pages/Repurpose/RepurposePage'));
const MarketingPage = lazy(() => import('./pages/Marketing/MarketingPage'));
const ClientsPage = lazy(() => import('./pages/Clients/ClientsPage'));
const PilotAdminPage = lazy(() => import('./pages/PilotAdminPage'));
const AutopilotPage = lazy(() => import('./pages/AutopilotPage'));
const StoryStudioPage = lazy(() => import('./pages/StoryStudioPage'));
const ReviewPage = lazy(() => import('./pages/Review/ReviewPage'));

function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <WorkspaceProvider>
            <Suspense fallback={<div role="status" aria-live="polite" style={{ padding: '2rem' }}>Loading page...</div>}>
            <Routes>
              {/* Public routes */}
              <Route path="/" element={<LandingPage />} />
              <Route path="/pricing" element={<PricingPage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/help" element={<HelpCenterPage />} />
              <Route path="/privacy" element={<LegalPage docSlug="privacy" />} />
              <Route path="/terms" element={<LegalPage docSlug="terms" />} />
              <Route path="/legal" element={<LegalPage docSlug="terms" />} />
              <Route path="/data-deletion" element={<LegalPage docSlug="data-deletion" />} />
              <Route path="/data-deletion/status" element={<DeletionStatusPage />} />

              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              {/* Client review links: public, no account needed */}
              <Route path="/review/:token" element={<ReviewPage />} />

              {/* Onboarding — requires auth, shown before dashboard */}
              <Route path="/consent" element={
                <AuthGuard>
                  <ConsentPage />
                </AuthGuard>
              } />
              <Route path="/onboarding" element={
                <AuthGuard>
                  <OnboardingPage />
                </AuthGuard>
              } />

              {/* Full-screen video editor (CapCut layout — no sidebar) */}
              <Route path="/editor" element={
                <AuthGuard>
                  <VideoEditorPage />
                </AuthGuard>
              } />

              {/* Protected routes */}
              <Route
                path="/dashboard"
                element={
                  <AuthGuard>
                    <DashboardLayout />
                  </AuthGuard>
                }
              >
                <Route index element={<DashboardPage />} />

                <Route path="connections" element={<ConnectionsPage />} />
                {/* Tabs that did the same job are one tab with a switcher; old addresses redirect. */}
                <Route path="scheduler" element={<ViewTabs label="Publish" views={[{ id: 'calendar', label: 'Calendar', icon: Calendar, element: <CalendarPage /> }, { id: 'new-post', label: 'New post', icon: FileVideo, element: <ContentStudioPage /> }]} />} />
                <Route path="content" element={<RedirectToView to="/dashboard/scheduler" value="new-post" />} />
                <Route path="ai-tools" element={<ViewTabs label="AI writer" views={[{ id: 'write', label: 'Write', icon: Sparkles, element: <AiToolsPage /> }, { id: 'repurpose', label: 'Repurpose', icon: Repeat2, element: <RepurposePage /> }]} />} />
                <Route path="analytics" element={<AnalyticsDashboard />} />
                <Route path="automation" element={<AutomationPage />} />
                <Route path="leads" element={<LeadsBoard />} />
                <Route path="billing" element={<BillingPage />} />
                <Route path="settings" element={<SettingsPage />} />
                <Route path="trending" element={<TrendingFeed />} />
                <Route path="dm" element={<DMManager />} />
                <Route path="ads" element={<RedirectToView to="/dashboard/marketing" param="tab" value="ads" />} />
                <Route path="launch" element={<RedirectToView to="/dashboard/marketing" param="tab" value="launch" />} />
                <Route path="podcast" element={<PodcastPage />} />
                <Route path="clips" element={<ViewTabs label="Clips" views={[{ id: 'clips', label: 'Clips', icon: Film, element: <ClipsPage /> }, { id: 'autopilot', label: 'Autopilot', icon: Bot, element: <AutopilotPage /> }]} />} />
                <Route path="repurpose" element={<RedirectToView to="/dashboard/ai-tools" value="repurpose" />} />
                <Route path="marketing" element={<MarketingPage />} />
                <Route path="clients" element={<ClientsPage />} />
                {/* Private pilot admin (server checks the pilotAdmin claim) */}
                <Route path="pilot-admin" element={<PilotAdminPage />} />
                <Route path="autopilot" element={<RedirectToView to="/dashboard/clips" value="autopilot" />} />
                <Route path="story" element={<StoryStudioPage />} />
                {/* Video editor moved to /editor for full-screen layout */}
              </Route>

              {/* Fallback */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            </Suspense>
            <DialogHost />
          </WorkspaceProvider>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}

export default App;
