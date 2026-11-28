export interface PushMessage {
  notificationId: number;
  username: string;
  subscriptionId: number;
  commentId: number;
  storyId: number;
  storyTitle: string;
  title: string;
  body?: string;
  url: string;
  tag: string;
  createdAt: number;
}
