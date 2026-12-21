const PostHogProviderWrapper = ({
  children,
}: {
  children: React.ReactNode;
}) => {
  // UltraScale: analytics removed
  return <>{children}</>;
};

export default PostHogProviderWrapper;
