import Link from 'next/link';
import { load, loadPeople } from '../../service-desk/_load';
import { CourseDetailClient } from './_components.js';
import type { Course, Enrollment } from '../page.js';

export default async function CourseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [{ data: course, error, status }, enrollments, people] = await Promise.all([
    load<Course>(`/lms/courses/${encodeURIComponent(id)}`),
    load<Enrollment[]>(`/lms/enrollments?courseId=${encodeURIComponent(id)}`),
    loadPeople(),
  ]);

  if (!course) {
    return (
      <div className="px-8 py-8 max-w-4xl">
        <Link href="/dashboard/lms" className="text-xs text-gray-400 hover:text-gray-700">
          ← LMS
        </Link>
        <p className="text-gray-500 text-sm mt-4">{status === 404 ? 'Course not found.' : error}</p>
      </div>
    );
  }

  return (
    <CourseDetailClient
      course={course}
      enrollments={enrollments.data ?? []}
      enrollmentsError={enrollments.error}
      people={people}
    />
  );
}
