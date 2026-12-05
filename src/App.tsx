import { useState, useEffect } from 'react';
import { UserProvider, useUser } from '@/hooks/useUser';
import { BottomNav, type TabKey } from '@/components/BottomNav';
import { LoadingScreen } from '@/components/Spinner';
import { ErrorState } from '@/components/StateViews';
import { MessageCircle } from 'lucide-react';
import { StudentHome } from '@/screens/StudentHome';
import { CourseList } from '@/screens/CourseList';
import { CoursePage } from '@/screens/CoursePage';
import { LessonPage } from '@/screens/LessonPage';
import { Profile } from '@/screens/Profile';
import { CreatorDashboard } from '@/screens/CreatorDashboard';
import { PlansScreen } from '@/screens/PlansScreen';
import { CourseEditor } from '@/screens/CourseEditor';
import { ImportInbox } from '@/screens/ImportInbox';
import { CourseStudents } from '@/screens/CourseStudents';
import { useI18n } from '@/lib/i18n';
import { useBackButton } from '@/hooks/useBackButton';
import { getDeepLinkTarget } from '@/lib/deepLink';
import { fetchLessonCourseId } from '@/lib/courseService';
import { QuestionsInbox } from '@/screens/QuestionsInbox';
import { QuizScreen } from '@/screens/QuizScreen';
import { CertificateScreen } from '@/screens/CertificateScreen';
import { VerifyCertificateScreen } from '@/screens/VerifyCertificateScreen';
import { TermsScreen } from '@/screens/TermsScreen';
import { AssignmentScreen } from '@/screens/AssignmentScreen';
import { AssignmentsOverview } from '@/screens/AssignmentsOverview';
import { AssignmentAnswers } from '@/screens/AssignmentAnswers';
import type { AssignmentOverview } from '@/lib/assignmentService';
import { FlashcardScreen } from '@/screens/FlashcardScreen';
import { hideSplash } from '@/lib/splash';

type Screen =
  | { name: 'tab' }
  | { name: 'course'; courseId: string }
  | { name: 'lesson'; courseId: string; lessonId: string; focusQuestions?: boolean }
  | { name: 'questions' }
  | { name: 'creator-dashboard' }
  | { name: 'import-inbox' }
  | { name: 'course-students'; courseId: string }
  | { name: 'quiz'; courseId: string; moduleId: string }
  | { name: 'certificate'; courseId: string }
  | { name: 'verify-certificate'; code: string }
  | { name: 'terms'; kind?: 'course' | 'plan' }
  | { name: 'assignment'; courseId: string; moduleId: string }
  | { name: 'submissions' }
  | { name: 'plans' }
  | { name: 'assignment-answers'; assignment: AssignmentOverview }
  | { name: 'flashcards'; courseId: string; moduleId: string | null }
  | { name: 'course-editor'; courseId: string | null; isNew: boolean };

function AppContent() {
  const { user, loading, error, notInTelegram } = useUser();
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<TabKey>('home');
  const [screenStack, setScreenStack] = useState<Screen[]>([]);

  // Telegram's back button (and Android's back key) returns to the previous
  // screen instead of closing the app; it is hidden on the main tabs.
  useBackButton(screenStack.length > 0 ? () => setScreenStack((s) => s.slice(0, -1)) : null);

  // Fade out the splash screen (index.html) once startup has finished.
  useEffect(() => {
    if (!loading) hideSplash();
  }, [loading]);

  // Handle deep link on mount
  useEffect(() => {
    if (!user) return;
    const target = getDeepLinkTarget();
    if (target && 'courseId' in target) {
      setScreenStack([{ name: 'course', courseId: target.courseId }]);
    } else if (target && 'questionLessonId' in target) {
      // The lesson's questions, with its course underneath for "back".
      const lessonId = target.questionLessonId;
      fetchLessonCourseId(lessonId).then((courseId) => {
        if (!courseId) return;
        setScreenStack([
          { name: 'course', courseId },
          { name: 'lesson', courseId, lessonId, focusQuestions: true },
        ]);
      });
    } else if (target && 'lessonId' in target) {
      // Back from a lesson file in the chat: the lesson, with its course underneath.
      const lessonId = target.lessonId;
      fetchLessonCourseId(lessonId).then((courseId) => {
        if (!courseId) return;
        setScreenStack([
          { name: 'course', courseId },
          { name: 'lesson', courseId, lessonId },
        ]);
      });
    } else if (target && 'submissionsInbox' in target) {
      setScreenStack([{ name: 'submissions' }]);
    } else if (target) {
      setScreenStack([{ name: 'verify-certificate', code: target.certificateCode }]);
    }
  }, [user]);

  if (loading) return <LoadingScreen message={t('app.starting')} />;
  if (notInTelegram) {
    return (
      <div className="min-h-screen bg-slate-50 max-w-lg mx-auto flex flex-col items-center justify-center px-6 text-center">
        <div className="h-16 w-16 rounded-2xl bg-sky-100 flex items-center justify-center mb-4">
          <MessageCircle className="h-8 w-8 text-sky-500" />
        </div>
        <h1 className="text-xl font-bold text-slate-800 mb-2">{t('app.openInTelegram.title')}</h1>
        <p className="text-sm text-slate-500 max-w-xs">{t('app.openInTelegram.body')}</p>
      </div>
    );
  }
  if (error) return <ErrorState message={error} />;
  if (!user) return <ErrorState message={t('app.profileLoadFailed')} />;

  const currentScreen = screenStack[screenStack.length - 1];

  const pushScreen = (screen: Screen) => setScreenStack((s) => [...s, screen]);
  const popScreen = () => setScreenStack((s) => s.slice(0, -1));
  const resetToTab = (tab: TabKey) => {
    setActiveTab(tab);
    setScreenStack([]);
  };

  // If we have a screen stack, render the top screen
  if (currentScreen) {
    switch (currentScreen.name) {
      case 'course':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <CoursePage
              courseId={currentScreen.courseId}
              onBack={popScreen}
              onOpenLesson={(courseId, lessonId) => pushScreen({ name: 'lesson', courseId, lessonId })}
              onOpenQuiz={(courseId, moduleId) => pushScreen({ name: 'quiz', courseId, moduleId })}
              onOpenCertificate={(courseId) => pushScreen({ name: 'certificate', courseId })}
              onOpenFlashcards={(courseId, moduleId) => pushScreen({ name: 'flashcards', courseId, moduleId })}
              onOpenTerms={() => pushScreen({ name: 'terms' })}
              onOpenAssignment={(courseId, moduleId) => pushScreen({ name: 'assignment', courseId, moduleId })}
            />
          </div>
        );
      case 'assignment':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <AssignmentScreen courseId={currentScreen.courseId} moduleId={currentScreen.moduleId} onBack={popScreen} />
          </div>
        );
      case 'plans':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <PlansScreen onBack={popScreen} onOpenTerms={() => pushScreen({ name: 'terms', kind: 'plan' })} />
          </div>
        );
      case 'submissions':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <AssignmentsOverview
              onBack={popScreen}
              onOpenAssignment={(assignment) => pushScreen({ name: 'assignment-answers', assignment })}
            />
          </div>
        );
      case 'assignment-answers':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <AssignmentAnswers
              key={currentScreen.assignment.assignment_id}
              assignment={currentScreen.assignment}
              onBack={popScreen}
            />
          </div>
        );
      case 'terms':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <TermsScreen kind={currentScreen.kind ?? 'course'} onBack={popScreen} />
          </div>
        );
      case 'lesson':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <LessonPage
              courseId={currentScreen.courseId}
              lessonId={currentScreen.lessonId}
              focusQuestions={currentScreen.focusQuestions}
              onBack={popScreen}
              onNavigateLesson={(courseId, lessonId) => {
                setScreenStack((s) => [...s.slice(0, -1), { name: 'lesson', courseId, lessonId }]);
              }}
              onOpenQuiz={(courseId, moduleId) => {
                // The quiz takes the lesson's place; back returns to the course.
                setScreenStack((s) => [...s.slice(0, -1), { name: 'quiz', courseId, moduleId }]);
              }}
              onOpenCertificate={(courseId) => {
                setScreenStack((s) => [...s.slice(0, -1), { name: 'certificate', courseId }]);
              }}
            />
          </div>
        );
      case 'quiz':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <QuizScreen
              courseId={currentScreen.courseId}
              moduleId={currentScreen.moduleId}
              onBack={popScreen}
              onGoToLesson={(courseId, lessonId) => {
                setScreenStack((s) => [...s.slice(0, -1), { name: 'lesson', courseId, lessonId }]);
              }}
              onOpenCertificate={(courseId) => {
                setScreenStack((s) => [...s.slice(0, -1), { name: 'certificate', courseId }]);
              }}
            />
          </div>
        );
      case 'flashcards':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <FlashcardScreen courseId={currentScreen.courseId} moduleId={currentScreen.moduleId} onBack={popScreen} />
          </div>
        );
      case 'certificate':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <CertificateScreen courseId={currentScreen.courseId} onBack={popScreen} />
          </div>
        );
      case 'verify-certificate':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <VerifyCertificateScreen code={currentScreen.code} onBack={popScreen} />
          </div>
        );
      case 'course-editor':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <CourseEditor
              courseId={currentScreen.courseId}
              isNew={currentScreen.isNew}
              onBack={popScreen}
            />
          </div>
        );
      case 'course-students':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <CourseStudents courseId={currentScreen.courseId} onBack={popScreen} />
          </div>
        );
      case 'questions':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <QuestionsInbox
              onBack={popScreen}
              onOpenLesson={(courseId, lessonId) => pushScreen({ name: 'lesson', courseId, lessonId, focusQuestions: true })}
            />
          </div>
        );
      case 'import-inbox':
        return (
          <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
            <ImportInbox onBack={popScreen} />
          </div>
        );
      default:
        break;
    }
  }

  // Default tab rendering
  const isCreator = user.role === 'creator';
  const effectiveTab = isCreator && activeTab === 'home' ? 'dashboard' : activeTab;

  return (
    <div className="min-h-screen bg-slate-50 max-w-lg mx-auto">
      <div className="pb-20">
        {effectiveTab === 'home' && (
          <StudentHome
            onOpenCourse={(courseId) => pushScreen({ name: 'course', courseId })}
            onOpenLesson={(courseId, lessonId) => pushScreen({ name: 'lesson', courseId, lessonId })}
            onOpenFlashcards={(courseId, moduleId) => pushScreen({ name: 'flashcards', courseId, moduleId })}
          />
        )}
        {effectiveTab === 'courses' && (
          <CourseList onOpenCourse={(courseId) => pushScreen({ name: 'course', courseId })} />
        )}
        {effectiveTab === 'profile' && <Profile />}
        {effectiveTab === 'dashboard' && (
          <CreatorDashboard
            onEditCourse={(courseId) => pushScreen({ name: 'course-editor', courseId, isNew: false })}
            onCreateCourse={() => pushScreen({ name: 'course-editor', courseId: null, isNew: true })}
            onOpenImports={() => pushScreen({ name: 'import-inbox' })}
            onOpenStudents={(courseId) => pushScreen({ name: 'course-students', courseId })}
            onOpenQuestions={() => pushScreen({ name: 'questions' })}
            onOpenSubmissions={() => pushScreen({ name: 'submissions' })}
            onOpenPlans={() => pushScreen({ name: 'plans' })}
          />
        )}
      </div>
      <BottomNav activeTab={effectiveTab} onTabChange={resetToTab} role={user.role} />
    </div>
  );
}

export default function App() {
  return (
    <UserProvider>
      <AppContent />
    </UserProvider>
  );
}
