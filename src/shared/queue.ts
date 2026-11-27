export interface PushMessage {
  notificationId: number;
  username: string;
  commentId: number;
  storyId: number;
  storyTitle: string;
  title: string;
  body?: string;
  url: string;
  tag: string;
  createdAt: number;
}
