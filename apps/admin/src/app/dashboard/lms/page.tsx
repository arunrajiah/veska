import { load, loadPeople } from '../service-desk/_load';
import { LMSPageClient } from './_components';

export interface Course {
  id: string;
  title: string;
  description: string | null;
  category: string;
  level: string;
  durationMinutes: number;
  content: unknown[];
  status: 'draft' | 'published';
  passingScore: number;
  isMandatory: boolean;
  authorId: string | null;
  // Counts arrive as strings. The list has them on the course, the detail inside stats.
  enrollmentCount?: string;
  completedCount?: string;
  stats?: { enrolledCount: string; completedCount: string; completionRate: string | null; avgScore: string | null };
  publishedAt: string | null;
  createdAt: string;
}

export interface Enrollment {
  id: string;
  courseId: string;
  courseTitle: string;
  userId: string;
  status: 'enrolled' | 'in-progress' | 'completed' | 'failed';
  progress: number;
  score: number | null;
  enrolledAt: string;
  completedAt: string | null;
}

export default async function LMSPage() {
  const [courses, enrollments, people] = await Promise.all([
    load<Course[]>('/lms/courses'),
    load<Enrollment[]>('/lms/enrollments'),
    loadPeople(),
  ]);

  return (
    <LMSPageClient
      courses={courses.data ?? []}
      enrollments={enrollments.data ?? []}
      people={people}
      loadError={courses.error ?? enrollments.error}
    />
  );
}
