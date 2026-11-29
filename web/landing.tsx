import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { Link } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import {
  ArrowRight,
  BookOpen,
  Bot,
  Check,
  ClipboardCheck,
  Code2,
  GraduationCap,
  Languages,
  Layers,
  Play,
  Sparkles,
} from 'lucide-react';
import { useData, type Course } from './api';
import { CourseThumbnail } from './course-thumbnail';
import { HomeIntro } from './home-intro';
import { Data, Empty } from './ui';

const NeuralScene = lazy(() => import('./neural-scene'));
const heroAssistants = [
  { name: 'ChatGPT', image: '/ai-agents/chatgpt.svg', subtitle: 'OpenAI' },
  { name: 'Claude', image: '/ai-agents/claude.svg', subtitle: 'Anthropic' },
  { name: 'Gemini', image: '/ai-agents/gemini.svg', subtitle: 'Google' },
  { name: 'Grok', image: '/ai-agents/grok.svg', subtitle: 'xAI' },
  { name: 'Perplexity', image: '/ai-agents/perplexity.svg', subtitle: 'Search AI' },
  { name: 'Copilot', image: '/ai-agents/copilot.svg', subtitle: 'Microsoft' },
  { name: 'DeepSeek', image: '/ai-agents/deepseek.svg', subtitle: 'Reasoning' },
  { name: 'Cursor', image: '/ai-agents/cursor.svg', subtitle: 'AI Code' },
];
export function GlassCard({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={'glass-card ' + className}>{children}</div>;
}
function Reveal({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? false : { y: 18 }}
      whileInView={{ y: 0 }}
      viewport={{ once: true, amount: 0.12 }}
      transition={{ duration: 0.45 }}
    >
      {children}
    </motion.div>
  );
}
function NeuralFallback() {
  return (
    <div className="neural-fallback" data-scene="fallback" aria-hidden="true">
      <div className="neural-fallback-globe">
        <div />
        <div />
        <div />
        <span />
      </div>
    </div>
  );
}
function IntelligenceVisual() {
  const [enabled, setEnabled] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const onUnavailable = useCallback(() => setUnavailable(true), []);
  useEffect(() => {
    const media = window.matchMedia(
      '(min-width: 601px) and (prefers-reduced-motion: no-preference)',
    );
    const update = () => setEnabled(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return (
    <div
      className="intelligence-visual"
      role="group"
      aria-label="AI assistants around a neural network"
    >
      <div className="scene-glow" />
      {enabled && !unavailable ? (
        <Suspense fallback={<NeuralFallback />}>
          <NeuralScene onUnavailable={onUnavailable} />
        </Suspense>
      ) : (
        <NeuralFallback />
      )}
      <ul className="hero-assistants" aria-label="AI assistants">
        {heroAssistants.map(({ name, image }) => (
          <li key={name} className="hero-agent-pill">
            <img
              src={image}
              alt=""
              width={26}
              height={26}
              loading="eager"
              decoding="async"
            />
            <span>{name}</span>
          </li>
        ))}
      </ul>
      <GlassCard className="floating-learning">
        <span className="floating-icon">
          <Languages size={19} />
        </span>
        <div>
          <strong>Learn in your language</strong>
          <small>English & తెలుగు</small>
        </div>
      </GlassCard>
      <GlassCard className="floating-project">
        <span className="floating-icon">
          <Code2 size={20} />
        </span>
        <div>
          <strong>Turn learning into building</strong>
          <small>Practice. Experiment. Create.</small>
        </div>
      </GlassCard>
    </div>
  );
}
export function CourseCard({ course }: { course: Course }) {
  return (
    <article className="premium-course card">
      <div className="course-cover">
        <CourseThumbnail course={course} />
        {course.level && <span className="tag">{course.level}</span>}
      </div>
      <div className="course-card-content">
        <small>
          {course.duration} days
          {course.category ? ' · ' + course.category : ''}
          {course.languages ? ' · ' + course.languages : ''}
        </small>
        <h3>{course.title}</h3>
        <p>{course.description}</p>
        <Link className="course-explore" to={'/courses/' + encodeURIComponent(course.slug)}>
          Explore course <ArrowRight size={17} />
        </Link>
      </div>
    </article>
  );
}
function Programs() {
  const courses = useData<Course[]>('/courses');
  return (
    <section className="wrap premium-section" id="programs">
      <Reveal>
        <div className="section-heading section-heading-row">
          <div>
            <span className="section-eyebrow">YOUR NEXT CHAPTER</span>
            <h2>Find your path into AI.</h2>
            <p>Practical programs, built and taught by your instructors.</p>
          </div>
          <Link className="text-link" to="/program">
            View all programs <ArrowRight size={16} />
          </Link>
        </div>
      </Reveal>
      <Data query={courses}>
        {(items) =>
          items.length ? (
            <div className="premium-course-grid">
              {items.map((course) => (
                <Reveal key={course.id}>
                  <CourseCard course={course} />
                </Reveal>
              ))}
            </div>
          ) : (
            <Empty>No courses available yet. New training programs will be announced soon.</Empty>
          )
        }
      </Data>
    </section>
  );
}
const journey = [
  {
    title: 'Learn concepts',
    body: 'Build understanding with clear, bilingual lesson material.',
    Icon: BookOpen,
  },
  {
    title: 'Watch demonstrations',
    body: 'Follow instructor videos and practical walkthroughs.',
    Icon: Play,
  },
  {
    title: 'Practice with AI tools',
    body: 'Explore prompts, experiment, and compare your results.',
    Icon: Sparkles,
  },
  {
    title: 'Complete assignments',
    body: 'Apply your learning and receive instructor feedback.',
    Icon: ClipboardCheck,
  },
  {
    title: 'Test your knowledge',
    body: 'Check your understanding with course assessments.',
    Icon: Check,
  },
  {
    title: 'Build real projects',
    body: 'Bring your skills together in something you can demonstrate.',
    Icon: Code2,
  },
];
export default function LandingPage() {
  return (
    <>
      <HomeIntro />
      <section className="premium-hero">
        <div className="hero-grid-texture" />
        <div className="wrap premium-hero-grid">
          <Reveal className="premium-hero-copy">
            <p className="hero-eyebrow">
              <span /> PRACTICAL SKILLS. REAL POSSIBILITIES.
            </p>
            <h1>
              Build Your Future <br />
              With <span>Artificial Intelligence</span>
            </h1>
            <p className="premium-hero-description">
              Learn AI through practical training, real-world projects, guided
              lessons, and intelligent learning assistance.
            </p>
            <div className="actions hero-ctas">
              <Link className="button primary gradient-button" to="/program">
                Explore Programs <ArrowRight size={18} />
              </Link>
              <Link className="button hero-secondary" to="/login/student">
                Student Login <ArrowRight size={17} />
              </Link>
            </div>
            <div className="hero-support">
              <span>
                <Check size={15} /> Instructor-guided learning
              </span>
              <span>
                <Languages size={16} /> English & Telugu
              </span>
            </div>
          </Reveal>
          <IntelligenceVisual />
        </div>
        <div className="wrap hero-highlights">
          {[
            [BookOpen, 'Practical AI learning'],
            [Languages, 'English & Telugu'],
            [ClipboardCheck, 'Guided assignments'],
            [Bot, 'AI learning assistant'],
            [Code2, 'Real-world projects'],
          ].map(([Icon, title]) => {
            const Symbol = Icon as typeof BookOpen;
            return (
              <div key={String(title)}>
                <Symbol size={18} />
                <span>{String(title)}</span>
              </div>
            );
          })}
        </div>
      </section>
      <Programs />
      <section
        className="learning-experience premium-section"
        id="learning-experience"
      >
        <div className="wrap">
          <Reveal>
            <div className="section-heading centered">
              <span className="section-eyebrow">A CLEAR PATH FORWARD</span>
              <h2>
                From “what is AI?” to
                <br />
                “look what I built.”
              </h2>
              <p>
                A structured learning experience, one meaningful step at a time.
              </p>
            </div>
          </Reveal>
          <div className="journey-grid">
            {journey.map(({ title, body, Icon }, index) => (
              <Reveal key={title}>
                <article className="journey-step">
                  <div className="journey-top">
                    <span className="feature-icon">
                      <Icon size={22} />
                    </span>
                    <span className="journey-number">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </div>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </article>
              </Reveal>
            ))}
          </div>
        </div>
      </section>
      <section className="wrap premium-section tutor-showcase">
        <Reveal className="tutor-showcase-copy">
          <span className="section-eyebrow">
            A LITTLE HELP. A LOT MORE CLARITY.
          </span>
          <h2>
            A learning assistant
            <br />
            that follows your lesson.
          </h2>
          <p>
            Ask your doubts as you learn. One AI Tutor uses published course
            material to explain concepts and guide your thinking.
          </p>
          <ul className="feature-checks">
            <li>
              <Check /> Current course and lesson context
            </li>
            <li>
              <Check /> Natural English and Telugu explanations
            </li>
            <li>
              <Check /> Step-by-step guidance with source references
            </li>
            <li>
              <Check /> Instructor support when you need it
            </li>
          </ul>
          <Link className="button secondary" to="/methodology">
            Explore the learning experience <ArrowRight size={17} />
          </Link>
        </Reveal>
        <Reveal>
          <GlassCard className="tutor-demo">
            <div className="tutor-demo-header">
              <span className="floating-icon">
                <Bot size={22} />
              </span>
              <div>
                <strong>One AI Tutor</strong>
                <small>Interface preview · Example conversation</small>
              </div>
              <span className="tag">EN / తెలుగు</span>
            </div>
            <div className="demo-chat">
              <div className="demo-question">
                How does AI predict the next word?
              </div>
              <div className="demo-answer">
                <span>
                  <Sparkles size={15} /> One AI Tutor
                </span>
                <p>
                  A language model uses the words so far and patterns learned
                  during training to estimate what could come next.
                </p>
                <p>
                  Try completing “The sky is…” Think about which word fits the
                  context.
                </p>
                <div className="demo-followup">
                  How would adding “at sunset” change your prediction?
                </div>
              </div>
            </div>
            <div className="demo-input">
              Ask a question about your lesson… <ArrowRight size={17} />
            </div>
          </GlassCard>
        </Reveal>
      </section>
      <section className="why-one premium-section">
        <div className="wrap">
          <Reveal>
            <div className="section-heading centered">
              <span className="section-eyebrow">
                BUILT AROUND THE WAY YOU LEARN
              </span>
              <h2>More than watching. Understanding.</h2>
            </div>
          </Reveal>
          <div className="why-grid">
            {[
              {
                Icon: Code2,
                title: 'Practical-first learning',
                body: 'Build confidence by applying ideas to meaningful tasks.',
              },
              {
                Icon: Languages,
                title: 'Bilingual explanations',
                body: 'Learn in English or Telugu, at your own pace.',
              },
              {
                Icon: Layers,
                title: 'Structured progress',
                body: 'Follow your course roadmap and see what comes next.',
              },
              {
                Icon: Bot,
                title: 'AI-assisted support',
                body: 'Get help grounded in your instructor’s course material.',
              },
              {
                Icon: GraduationCap,
                title: 'Instructor guidance',
                body: 'Ask questions, submit work, and learn from feedback.',
              },
            ].map(({ Icon, title, body }) => (
              <Reveal key={title}>
                <GlassCard>
                  <Icon size={24} />
                  <h3>{title}</h3>
                  <p>{body}</p>
                </GlassCard>
              </Reveal>
            ))}
          </div>
        </div>
      </section>
      <section className="wrap premium-section">
        <Reveal>
          <div className="premium-callout">
            <div>
              <span className="section-eyebrow">
                YOUR FUTURE STARTS WITH A FIRST STEP
              </span>
              <h2>
                Make AI part of
                <br />
                what you can do.
              </h2>
              <p>
                Explore the programs. Start learning. Build something that
                matters.
              </p>
            </div>
            <div className="actions">
              <Link className="button primary gradient-button" to="/register">
                Get Started <ArrowRight size={18} />
              </Link>
              <Link className="button hero-secondary" to="/contact">
                Talk to the training center
              </Link>
            </div>
          </div>
        </Reveal>
      </section>
    </>
  );
}
