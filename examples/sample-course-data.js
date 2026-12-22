/*
 * SAMPLE COURSE DATA — for previewing the template only.
 * Every value here is invented for demonstration. It is not an SCTCC course,
 * instructor, or schedule. Real syllabi must use the official SCTCC Course Outline.
 */
window.SCTCC_SAMPLE_DATA = {
  schemaVersion: "1.2",
  meta: {
    syllabusVersion: "1.0",
    lastRevised: "2027-01-04"
  },
  course: {
    prefix: "ITEC",
    number: "0000",
    title: "Sample Course (Template Preview)",
    term: "Spring",
    year: "2027",
    credits: { total: 3, lecture: 2, laboratory: 1, soe: 0 },
    modality: "hybrid",
    onlineFormat: "",
    releaseDay: "",
    releaseTime: "",
    modalityNote: "The lecture component of this course is online with pre-recorded lectures.",
    location: "1-000",
    startDate: "2027-01-11",
    endDate: "2027-05-14",
    dropDate: "2027-01-15",
    withdrawalDate: "2027-04-02",
    meetingPattern: { meetingsPerWeek: 2, days: ["Monday", "Wednesday"], startTime: "09:00", endTime: "10:50" },
    separateLab: false,
    labPattern: { days: [], startTime: "", endTime: "", location: "" },
    courseLogin: "",
    prerequisites: {
      intro: "This course requires any of these 2 prerequisite categories:",
      items: [
        "Sample prerequisite course with a grade of C or better",
        "Instructor permission"
      ]
    },
    corequisites: "",
    description: "This sample description stands in for the course description copied from eServices and the SCTCC Course Outline.",
    outcomes: [
      "Sample outcome one, copied from the SCTCC Course Outline",
      "Sample outcome two, copied from the SCTCC Course Outline",
      "Sample outcome three, copied from the SCTCC Course Outline"
    ],
    mnTransferGoal: ""
  },
  instructor: {
    name: "Sample Instructor",
    credentials: "M.S.",
    email: "instructor@example.edu",
    phone: "320-000-0000",
    office: "Room 1-000 (residential) and virtual by appointment",
    officeHoursBlocks: [
      { days: ["Monday", "Wednesday"], startTime: "11:00", endTime: "12:00", location: "" }
    ],
    officeHours: "Other times by appointment",
    bookingUrl: "",
    preferredContactMethod: "email",
    responseTime: "You can expect a response to email questions within 24 hours Mondays–Thursdays.",
    biography: "This sample biography shows where an instructor can introduce themselves.",
    philosophy: "This sample statement shows where an instructor can describe their educational philosophy.",
    photoUrl: "",
    photoData: "",
    photoAlt: ""
  },
  materials: {
    required: [
      "Sample textbook title, edition, publisher (ISBN 000-0-00-000000-0)",
      "Sample lab software license (provided through D2L)"
    ],
    recommended: [
      "Sample study guide (optional)"
    ],
    requiredTechnologyAdditions: [
      "Webcam and microphone for virtual office hours"
    ],
    technicalSkills: [
      "Basic computer and file-management skills",
      "Comfort navigating websites and D2L Brightspace"
    ]
  },
  policies: {
    attendance: "Please see me or send me an email with any attendance-related issues throughout the semester.",
    lateWork: "Late work is not accepted. Extra time for illness or similar circumstances must be requested before the due date.",
    acceptedFileFormats: "",
    classEnvironment: "",
    programDiversity: "",
    aiPolicy: "This sample shows where an instructor states the course's AI rules, for example: AI tools may be used to brainstorm and to check grammar. Work you submit must be your own, and any AI use must be described in a note with the assignment."
  },
  grading: {
    calculationMethod: "points",
    scaleSource: "college",
    intro: "This sample course has 15 weeks of instruction. Assessments for the course include weekly labs, quizzes, a midterm exam, a final exam, and a final project.",
    categories: [
      { name: "Labs", count: 10, pointsEach: 20, weight: 0, notes: "" },
      { name: "Quizzes", count: 5, pointsEach: 20, weight: 0, notes: "" },
      { name: "Midterm Exam", count: 1, pointsEach: 100, weight: 0, notes: "" },
      { name: "Final Exam", count: 1, pointsEach: 100, weight: 0, notes: "Taken during final exam week" },
      { name: "Final Project", count: 1, pointsEach: 100, weight: 0, notes: "Requirements and rubric are posted in D2L" }
    ],
    scale: [
      { label: "A", minPercent: 90, maxPercent: 100 },
      { label: "B", minPercent: 80, maxPercent: 89 },
      { label: "C", minPercent: 70, maxPercent: 79 },
      { label: "D", minPercent: 60, maxPercent: 69 },
      { label: "F", minPercent: 0, maxPercent: 59 }
    ],
    gradesNarrative: {
      postedWhere: "You can check your grade through D2L Brightspace Grades at any point during the semester. If you have any questions, please contact me immediately.",
      turnaround: "You can expect to have graded assignments returned within 5 days of the due date of the assignment.",
      contact: "",
      additional: "Your grade will reflect how well you have mastered the material, not how hard you have worked."
    },
    timeCommitment: "You should expect to spend two hours outside of class for each hour of lecture and one hour outside of class for each hour of lab. For this course, that means a total expectation of 6 hours per week outside of the classroom. If you do not feel you can fulfill this expectation, you should consider whether this class best fits this term for you."
  },
  calendar: {
    locationStatement: "The complete, current schedule is also posted in D2L under Content > Course Schedule.",
    mode: "meetings",
    startDate: "",
    endDate: "",
    meetingsPerWeek: 2,
    meetingDays: ["Monday", "Wednesday"],
    useFirstWeekSchedule: false,
    firstWeekDays: [],
    includeFinalsWeek: true,
    showExcludedAsRows: true,
    excludedDates: [
      { date: "2027-01-18", label: "Martin Luther King - No Classes - College Closed" },
      { date: "2027-02-15", label: "President's Day - No Classes - College Closed" },
      { date: "2027-03-08", label: "Spring Break - No Classes" },
      { date: "2027-03-10", label: "Spring Break - No Classes" }
    ],
    entries: [
      { week: 1, meeting: 1, date: "2027-01-11", topic: "Course introduction", preparation: "Read the syllabus", due: "", notes: "", noClass: false },
      { week: 1, meeting: 2, date: "2027-01-13", topic: "Sample topic 1", preparation: "Chapter 1", due: "Introduction discussion", notes: "", noClass: false },
      { week: 2, meeting: 0, date: "2027-01-18", topic: "", preparation: "", due: "", notes: "Martin Luther King - No Classes - College Closed", noClass: true },
      { week: 2, meeting: 3, date: "2027-01-20", topic: "Sample topic 2", preparation: "Chapter 2", due: "Lab 1", notes: "", noClass: false },
      { week: 3, meeting: 4, date: "2027-01-25", topic: "Sample topic 3", preparation: "Chapter 3", due: "Quiz 1", notes: "", noClass: false },
      { week: 3, meeting: 5, date: "2027-01-27", topic: "Sample topic 3, continued", preparation: "", due: "Lab 2", notes: "", noClass: false }
    ]
  },
  vendors: [
    {
      name: "Sample Publisher Lab Platform",
      purpose: "Weekly virtual lab activities",
      accessibilityUrl: "https://www.example.com/accessibility",
      noAccessibilityStatement: false,
      vpatUrl: "",
      privacyUrl: "https://www.example.com/privacy",
      accountRequired: "yes",
      dataCollected: "Name, school email address, and lab scores",
      alternativeAccess: "Contact the instructor for an alternative lab assignment.",
      supportUrl: "https://www.example.com/support"
    }
  ],
  optionalSections: {
    instructorPhoto: false,
    instructorBiography: true,
    educationalPhilosophy: false,
    courseLogin: false,
    mnTransferGoal: false,
    turnitin: false,
    classEnvironment: false,
    programDiversity: false,
    academicIntegrityExamples: false,
    timeCommitment: true,
    recommendedMaterials: true
  }
};
